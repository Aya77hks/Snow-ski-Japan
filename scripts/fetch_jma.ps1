# 気象庁「過去の気象データ・ダウンロード」から元データを取得するスクリプト
#   1. 都道府県ごとの地点一覧を読み、積雪を観測中の地点を raw/jma_stations.csv に保存
#   2. その全地点の「月最深積雪」(月別値) を 1 回のリクエストで raw/jma_snow_monthly.csv に保存
#   3. 同じ条件を、気象庁ツールの「検索条件を読み込む」で使える raw/obsdl_request.json に保存
#   4. 地点の英語名のため、気象庁のアメダス地点表 (amedastable.json) を raw/ に保存
#
# 使い方 (PowerShell 5.1):  powershell -ExecutionPolicy Bypass -File scripts\fetch_jma.ps1
# 気象庁は「自動化ツール等による過度のアクセスはお控えください」としているため、
# リクエストの間に待ち時間を入れ、積雪 CSV は 1 回だけ取得する。

param(
  [string]$OutDir = (Join-Path $PSScriptRoot '..\raw'),
  [string]$StartYear = '1996', [string]$StartMonth = '12',
  [string]$EndYear = '2026', [string]$EndMonth = '4'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8 = New-Object System.Text.UTF8Encoding $false
$base = 'https://www.data.jma.go.jp/risk/obsdl/'
$OutDir = [IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force $OutDir | Out-Null

# セッション (Cookie) を作る
$null = Invoke-WebRequest -Uri ($base + 'index.php') -SessionVariable session -UseBasicParsing

# ---- 1. 地点一覧 -----------------------------------------------------------
# 府県番号 (気象庁の prec_no)。北海道は振興局ごとに 11〜24。
$codes = @(11..24) + @(31..36) + @(40..46) + @(48..57) + @(60..69) + @(71..74) + @(81..88) + @(91)

function Convert-DegMin([string]$deg, [string]$min) { return [math]::Round([double]$deg + [double]$min / 60, 4) }

$stations = [ordered]@{}
$skipped = @{}
foreach ($pd in $codes) {
  $res = Invoke-WebRequest -Method Post -Uri ($base + 'top/station') -Body @{ pd = "$pd" } -WebSession $session -UseBasicParsing
  $ms = New-Object IO.MemoryStream
  $res.RawContentStream.CopyTo($ms)
  $json = $utf8.GetString($ms.ToArray()) | ConvertFrom-Json
  foreach ($m in $json.markers) {
    if ($m.kind -ne 'station') { continue }
    if ($stations.Contains($m.stid) -or $skipped.ContainsKey($m.stid)) { continue }
    # kansoku は 6 桁 (降水・風・気温・日照・積雪・湿度)。5 桁目が 1 なら積雪を観測している
    $k = [string]$m.kansoku
    if ($k.Length -lt 5 -or $k[4] -ne '1' -or $m.ended) { $skipped[$m.stid] = $true; continue }
    $t = [string]$m.title
    $kana = if ($t -match 'カナ:([^\n]+)') { $Matches[1].Trim() } else { '' }
    $lat = if ($t -match '北緯：(\d+)度([\d.]+)分') { Convert-DegMin $Matches[1] $Matches[2] } else { '' }
    $lon = if ($t -match '東経：(\d+)度([\d.]+)分') { Convert-DegMin $Matches[1] $Matches[2] } else { '' }
    $elev = if ($t -match '標高：([-\d.]+)m') { $Matches[1] } else { '' }
    $stations[$m.stid] = [pscustomobject]@{ id = $m.stid; name = $m.stname; kana = $kana; pref = $pd; lat = $lat; lon = $lon; elev = $elev; kansoku = $k }
  }
  Start-Sleep -Milliseconds 600
}

$lines = @('id,name,kana,pref_code,lat,lon,elev_m')
foreach ($s in $stations.Values) { $lines += ('{0},{1},{2},{3},{4},{5},{6}' -f $s.id, $s.name, $s.kana, $s.pref, $s.lat, $s.lon, $s.elev) }
[IO.File]::WriteAllText((Join-Path $OutDir 'jma_stations.csv'), ($lines -join "`n") + "`n", $utf8)
Write-Host ("stations with snow observation: {0}" -f $stations.Count)

# ---- 2. 月最深積雪 (月別値) の CSV ----------------------------------------
$ids = @($stations.Keys)
$idJson = '[' + (($ids | ForEach-Object { '"' + $_ + '"' }) -join ',') + ']'
$ymd = '["{0}","{1}","{2}","{3}","1","1"]' -f $StartYear, $EndYear, $StartMonth, $EndMonth
$body = @{
  stationNumList  = $idJson
  aggrgPeriod     = '5'              # 5 = 月別値
  elementNumList  = '[["501",""]]'   # 501 = 最深積雪 (月別値では「月最深積雪」)
  interAnnualType = '1'              # 1 = 連続した期間
  ymdList         = $ymd
  option          = '{"list":["obs"],"nyear":0}'
  downloadFlag    = 'true'
  rmkFlag         = '1'              # 利用上注意が必要なデータも出す (品質情報で判断する)
  disconnectFlag  = '1'              # 観測環境の変化前の値も出す (均質番号で判断する)
  youbiFlag       = '0'
  fukenFlag       = '0'
  kijiFlag        = '0'
  csvFlag         = '1'              # すべて数値で格納 (品質情報などが別の列になる)
  jikantaiFlag    = '0'
  jikantaiList    = '[]'
  ymdLiteral      = '1'
}
$csvPath = Join-Path $OutDir 'jma_snow_monthly.csv'
$res = Invoke-WebRequest -Method Post -Uri ($base + 'show/table') -Body $body -WebSession $session -UseBasicParsing -OutFile $csvPath -PassThru
$cd = $res.Headers['Content-Disposition']
if (-not ($cd -match '^attachment')) { throw "CSV was not returned (Content-Disposition: $cd). See $csvPath" }
Write-Host ("snow CSV saved: {0} bytes" -f (Get-Item $csvPath).Length)

# ---- 3. 気象庁ツールで読み込める検索条件ファイル ---------------------------
$disp = [ordered]@{}
foreach ($s in $stations.Values) { $disp[$s.id] = [ordered]@{ name = $s.name; prid = "$($s.pref)"; kansoku = $s.kansoku } }
$req = [ordered]@{
  format = 'obsdl-param'; version = 1; savedAt = (Get-Date).ToString('s')
  request = [ordered]@{
    stationNumList = $ids; aggrgPeriod = '5'; elementNumList = @(, @('501', '')); interAnnualType = '1'
    ymdList = @($StartYear, $EndYear, $StartMonth, $EndMonth, '1', '1'); option = [ordered]@{ list = @('obs'); nyear = 0 }
    rmkFlag = 1; disconnectFlag = 1; kijiFlag = 0; youbiFlag = 0; fukenFlag = 0; jikantaiFlag = 0; jikantaiList = @(); csvFlag = 1; ymdLiteral = 1; downloadFlag = $false
  }
  display = [ordered]@{ stations = $disp; elementLabels = @('月最深積雪'); ndaytype = 1 }
}
[IO.File]::WriteAllText((Join-Path $OutDir 'obsdl_request.json'), ($req | ConvertTo-Json -Depth 6), $utf8)

# ---- 4. 英語の地点名 (気象庁 アメダス地点表) -------------------------------
Start-Sleep -Milliseconds 600
Invoke-WebRequest -Uri 'https://www.jma.go.jp/bosai/amedas/const/amedastable.json' -UseBasicParsing -OutFile (Join-Path $OutDir 'amedastable.json')

# ---- 取得記録 ---------------------------------------------------------------
$log = [ordered]@{
  retrieved = (Get-Date).ToString('yyyy-MM-dd')
  source = 'https://www.data.jma.go.jp/risk/obsdl/index.php'
  element = 'monthly maximum snow depth (月最深積雪), aggrgPeriod=5, element=501'
  period = "$StartYear-$StartMonth to $EndYear-$EndMonth"
  stations = $stations.Count
}
[IO.File]::WriteAllText((Join-Path $OutDir 'fetch_log.json'), ($log | ConvertTo-Json), $utf8)
Write-Host 'done'
