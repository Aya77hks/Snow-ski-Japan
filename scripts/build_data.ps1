# raw/ の気象庁データ (fetch_jma.ps1 で取得) を、サイトで使う data/snow.json に変換する
#
# 使い方 (PowerShell 5.1):  powershell -ExecutionPolicy Bypass -File scripts\build_data.ps1
#
# ルール (推測・補間はしない):
#   - 品質情報 8 (正常値) と 5 (準正常値: 資料の欠けが許容範囲) の値だけ使う
#   - 4 (資料不足値)・2 (疑問値)・1 (欠測)・0 (観測していない) は null にする
#   - 「現象なし情報」が 1 の月は 0 cm とする
#   - シーズンは 12 月を翌年の冬に含める (例: 2025/26 = 2025年12月〜2026年4月)
#   - 平均は、値のあるシーズンが $MinSeasons 以上ある場合だけ出す
#   - どの月にも値がない地点は出力しない

param(
  [string]$Root = (Join-Path $PSScriptRoot '..'),
  [int]$FirstSeason = 1996,
  [int]$LastSeason = 2025,
  [int]$MinSeasons = 10
)

$ErrorActionPreference = 'Stop'
$Root = [IO.Path]::GetFullPath($Root)
$raw = Join-Path $Root 'raw'
$dataDir = Join-Path $Root 'data'
New-Item -ItemType Directory -Force $dataDir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding $false
$sjis = [Text.Encoding]::GetEncoding(932)
$months = @(12, 1, 2, 3, 4)
$nSeasons = $LastSeason - $FirstSeason + 1

function ConvertTo-JsonString([string]$s) {
  if ($null -eq $s) { return 'null' }
  return '"' + ($s -replace '\\', '\\' -replace '"', '\"') + '"'
}
function ConvertTo-JsonNumber($x) {
  if ($null -eq $x) { return 'null' }
  return ([double]$x).ToString([Globalization.CultureInfo]::InvariantCulture)
}

# ---- 地点一覧 -----------------------------------------------------------------
$stations = @(Import-Csv (Join-Path $raw 'jma_stations.csv') -Encoding UTF8)

# ---- 英語名 (気象庁 アメダス地点表) ------------------------------------------
$amedas = [IO.File]::ReadAllText((Join-Path $raw 'amedastable.json'), $utf8) | ConvertFrom-Json
$amList = foreach ($p in $amedas.PSObject.Properties) {
  $a = $p.Value
  [pscustomobject]@{ kj = $a.kjName; en = $a.enName; lat = $a.lat[0] + $a.lat[1] / 60; lon = $a.lon[0] + $a.lon[1] / 60 }
}
function Find-EnglishName($st) {
  $lat = [double]$st.lat; $lon = [double]$st.lon
  $base = ($st.name -replace '（.*$', '')
  $best = $null; $bestD = 1e9
  foreach ($a in $amList) {
    $d = [math]::Abs($a.lat - $lat) + [math]::Abs($a.lon - $lon)
    if ($d -lt $bestD) { $bestD = $d; $best = $a }
  }
  # 位置がほぼ同じ (約3km以内) で、名前も一致するものだけ採用する
  if ($best -and $bestD -lt 0.05 -and ($best.kj -eq $st.name -or $best.kj -eq $base -or $st.name.StartsWith($best.kj))) { return $best.en }
  return $null
}

# ---- 積雪 CSV ---------------------------------------------------------------
$csvPath = Join-Path $raw 'jma_snow_monthly.csv'
$lines = [IO.File]::ReadAllLines($csvPath, $sjis)
$downloaded = ($lines[0] -replace '^.*?：', '').Trim()     # 例: 2026/12/01 05:56:49 (日本時間)
$names = $lines[2].Split(',')
$sub = $lines[5].Split(',')

# 列のまとまり (値, [現象なし情報], 品質情報, 均質番号) を地点ごとに作る
$groups = New-Object System.Collections.ArrayList
for ($c = 1; $c -lt $sub.Length; $c++) {
  switch ($sub[$c]) {
    ''             { [void]$groups.Add(@{ v = $c; nashi = -1; q = -1; h = -1 }) }
    '現象なし情報' { $groups[$groups.Count - 1].nashi = $c }
    '品質情報'     { $groups[$groups.Count - 1].q = $c }
    '均質番号'     { $groups[$groups.Count - 1].h = $c }
  }
}
if ($groups.Count -ne $stations.Count) { throw "column groups ($($groups.Count)) != stations ($($stations.Count))" }
for ($i = 0; $i -lt $stations.Count; $i++) {
  $n = $names[$groups[$i].v]
  if ($n -ne $stations[$i].name) { throw "station order mismatch at $i : csv=$n list=$($stations[$i].name)" }
}

# 値を入れる箱: [地点][月][シーズン]
$vals = @{}; $homog = @{}
foreach ($s in $stations) {
  $vals[$s.id] = @{}; foreach ($m in $months) { $vals[$s.id][$m] = New-Object 'object[]' $nSeasons }
  $homog[$s.id] = New-Object 'object[]' $nSeasons
}
$stat = @{ used8 = 0; used5 = 0; dropped4 = 0; dropped2 = 0; dropped1 = 0; notObserved = 0 }

for ($r = 6; $r -lt $lines.Length; $r++) {
  $cells = $lines[$r].Split(',')
  if ($cells[0] -notmatch '^(\d{4})/(\d{1,2})$') { continue }
  $y = [int]$Matches[1]; $m = [int]$Matches[2]
  if ($months -notcontains $m) { continue }
  $season = if ($m -eq 12) { $y } else { $y - 1 }
  $si = $season - $FirstSeason
  if ($si -lt 0 -or $si -ge $nSeasons) { continue }
  for ($i = 0; $i -lt $stations.Count; $i++) {
    $g = $groups[$i]; $id = $stations[$i].id
    $q = $cells[$g.q]
    if ($g.h -ge 0 -and $cells[$g.h] -ne '' -and $null -eq $homog[$id][$si]) { $homog[$id][$si] = [int]$cells[$g.h] }
    # (switch の中の continue は for を抜けないので、フラグで判定する)
    $ok = $false
    switch ($q) {
      '8' { $stat.used8++; $ok = $true }
      '5' { $stat.used5++; $ok = $true }
      '4' { $stat.dropped4++ }
      '2' { $stat.dropped2++ }
      '1' { $stat.dropped1++ }
      default { $stat.notObserved++ }
    }
    if (-not $ok) { continue }
    if ($g.nashi -ge 0 -and $cells[$g.nashi] -eq '1') { $vals[$id][$m][$si] = 0; continue }
    $v = $cells[$g.v]
    if ($v -ne '') { $vals[$id][$m][$si] = [int][math]::Round([double]::Parse($v, [Globalization.CultureInfo]::InvariantCulture)) }
  }
}

# ---- JSON を組み立てる ---------------------------------------------------------
$sb = New-Object System.Text.StringBuilder
$kept = 0; $noEn = @()
$dl = $downloaded -replace '/', '-'
[void]$sb.Append('{"meta":{')
[void]$sb.Append('"source_url":"https://www.data.jma.go.jp/risk/obsdl/index.php",')
[void]$sb.Append('"element":"monthly_max_snow_depth_cm",')
[void]$sb.Append('"downloaded_jst":' + (ConvertTo-JsonString $dl) + ',')
[void]$sb.Append('"first_season":' + $FirstSeason + ',"last_season":' + $LastSeason + ',')
[void]$sb.Append('"months":[12,1,2,3,4],"quality_used":[8,5],"min_seasons_for_mean":' + $MinSeasons + '},')
[void]$sb.Append('"stations":[')
$first = $true
foreach ($s in $stations) {
  $id = $s.id
  $any = $false
  foreach ($m in $months) { foreach ($x in $vals[$id][$m]) { if ($null -ne $x) { $any = $true; break } }; if ($any) { break } }
  if (-not $any) { continue }
  $kept++
  $en = Find-EnglishName $s
  if (-not $en) { $noEn += $s.name }
  if (-not $first) { [void]$sb.Append(',') }; $first = $false
  [void]$sb.Append('{"id":' + (ConvertTo-JsonString $id))
  [void]$sb.Append(',"name":' + (ConvertTo-JsonString $s.name) + ',"en":' + (ConvertTo-JsonString $en) + ',"kana":' + (ConvertTo-JsonString $s.kana))
  [void]$sb.Append(',"pref":' + $s.pref_code + ',"lat":' + (ConvertTo-JsonNumber $s.lat) + ',"lon":' + (ConvertTo-JsonNumber $s.lon) + ',"elev":' + (ConvertTo-JsonNumber $s.elev_m))
  $vParts = @(); $meanParts = @(); $nParts = @()
  foreach ($m in $months) {
    $arr = $vals[$id][$m]
    $vParts += ('"' + $m + '":[' + (($arr | ForEach-Object { ConvertTo-JsonNumber $_ }) -join ',') + ']')
    $present = @($arr | Where-Object { $null -ne $_ })
    $cnt = $present.Count
    $mean = if ($cnt -ge $MinSeasons) { [math]::Round(($present | Measure-Object -Average).Average) } else { $null }
    $meanParts += ('"' + $m + '":' + (ConvertTo-JsonNumber $mean))
    $nParts += ('"' + $m + '":' + $cnt)
  }
  [void]$sb.Append(',"v":{' + ($vParts -join ',') + '},"mean":{' + ($meanParts -join ',') + '},"n":{' + ($nParts -join ',') + '}')
  # 均質番号が前のシーズンから変わったシーズン (観測場所の移転など)
  $chg = @(); $prev = $null
  for ($si = 0; $si -lt $nSeasons; $si++) {
    $h = $homog[$id][$si]
    if ($null -ne $h) { if ($null -ne $prev -and $h -ne $prev) { $chg += $si }; $prev = $h }
  }
  [void]$sb.Append(',"hchg":[' + ($chg -join ',') + ']}')
}
[void]$sb.Append(']}')
[IO.File]::WriteAllText((Join-Path $dataDir 'snow.json'), $sb.ToString(), $utf8)

Write-Host ("downloaded (JST): {0}" -f $downloaded)
Write-Host ("stations kept: {0} / {1}" -f $kept, $stations.Count)
Write-Host ("values used: quality8={0} quality5={1}; dropped: 4={2} 2={3} 1={4} not-observed={5}" -f $stat.used8, $stat.used5, $stat.dropped4, $stat.dropped2, $stat.dropped1, $stat.notObserved)
Write-Host ("no English name: {0} ({1})" -f $noEn.Count, ($noEn -join ' '))
Write-Host ("snow.json bytes: {0}" -f (Get-Item (Join-Path $dataDir 'snow.json')).Length)
