# raw/resorts/*.json (各スキー場の公式サイトから集めた情報) を data/resorts.json にまとめる
#   - 住所から緯度経度を求める (国土地理院 住所検索)。結果は raw/resorts_geocode.json に保存し、次回からはそれを使う
#   - 住所検索の結果がずれる場合は raw/resorts_location_override.json に {"id": [lat, lon, "理由"]} を書くと優先される
#
# 使い方 (PowerShell 5.1):  powershell -ExecutionPolicy Bypass -File scripts\build_resorts.ps1
param([string]$Root = (Join-Path $PSScriptRoot '..'))

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = [IO.Path]::GetFullPath($Root)
$raw = Join-Path $Root 'raw'
$utf8 = New-Object System.Text.UTF8Encoding $false

$cachePath = Join-Path $raw 'resorts_geocode.json'
$cache = @{}
if (Test-Path $cachePath) {
  $c = [IO.File]::ReadAllText($cachePath, $utf8) | ConvertFrom-Json
  foreach ($p in $c.PSObject.Properties) { $cache[$p.Name] = $p.Value }
}
$override = @{}
$ovPath = Join-Path $raw 'resorts_location_override.json'
if (Test-Path $ovPath) {
  $o = [IO.File]::ReadAllText($ovPath, $utf8) | ConvertFrom-Json
  foreach ($p in $o.PSObject.Properties) { $override[$p.Name] = $p.Value }
}

$rename = @{}
$rnPath = Join-Path $raw 'resorts_rename.json'
if (Test-Path $rnPath) {
  $o = [IO.File]::ReadAllText($rnPath, $utf8) | ConvertFrom-Json
  foreach ($p in $o.PSObject.Properties) { if (-not $p.Name.StartsWith('_')) { $rename[$p.Name] = [string]$p.Value } }
}

$ticket = @{}
$tkPath = Join-Path $raw 'resorts_ticket_range.json'
if (Test-Path $tkPath) {
  $o = [IO.File]::ReadAllText($tkPath, $utf8) | ConvertFrom-Json
  foreach ($p in $o.PSObject.Properties) { if (-not $p.Name.StartsWith('_')) { $ticket[$p.Name] = $p.Value } }
}

function Get-Json([string]$url) {
  $res = Invoke-WebRequest -Uri $url -UseBasicParsing -UserAgent 'ski-snow-map-student-project/1.0'
  $ms = New-Object IO.MemoryStream; $res.RawContentStream.CopyTo($ms)
  return ($utf8.GetString($ms.ToArray()) | ConvertFrom-Json)
}
# 郵便番号・かっこ書きを除いた住所
function Get-CleanAddress([string]$a) {
  $a = ($a -split '[／/]')[0]                 # 住所が2つ書かれている場合は最初のもの
  $a = $a -replace '^[^：:]*[：:]\s*(?=〒|\S+?[都道府県市])', ''   # 「南エリア：」のような見出し
  $a = $a -replace '〒?\s*\d{3}-\d{4}\s*', ''
  $a = $a -replace '[（(].*?[）)]', ''
  $a = $a -replace '番地先$', '番地'
  return $a.Trim()
}
# 国土地理院 住所検索 (1件目)。市町村までしか一致しない場合は coarse とする
function Find-Gsi([string]$q) {
  $key = 'gsi:' + $q
  if (-not $cache.ContainsKey($key)) {
    $hits = @(Get-Json ('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + [Uri]::EscapeDataString($q)))
    $cache[$key] = if ($hits.Count -gt 0) { $hits[0] } else { $null }
    Start-Sleep -Milliseconds 400
  }
  $h = $cache[$key]
  if (-not $h) { return $null }
  $title = [string]$h.properties.title
  $coarse = $title -match '^(.{2,3}?[都道府県])?(.+?郡)?[^都道府県郡]+?[市町村]$'
  return [pscustomobject]@{ lat = [double]$h.geometry.coordinates[1]; lon = [double]$h.geometry.coordinates[0]; title = $title; coarse = $coarse }
}
# OpenStreetMap Nominatim でスキー場名を検索 (住所で市町村までしか分からないときだけ使う)
function Find-Osm([string]$name) {
  $key = 'osm:' + $name
  if (-not $cache.ContainsKey($key)) {
    $hits = @(Get-Json ('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=jp&q=' + [Uri]::EscapeDataString($name)))
    $cache[$key] = if ($hits.Count -gt 0) { $hits[0] } else { $null }
    Start-Sleep -Milliseconds 1100
  }
  $h = $cache[$key]
  if (-not $h) { return $null }
  return [pscustomobject]@{ lat = [double]$h.lat; lon = [double]$h.lon; title = [string]$h.display_name }
}

$out = @()
$retrieved = @()
foreach ($f in Get-ChildItem (Join-Path $raw 'resorts') -Filter *.json | Sort-Object Name) {
  try { $r = [IO.File]::ReadAllText($f.FullName, $utf8) | ConvertFrom-Json }
  catch { Write-Warning "skip $($f.Name): $($_.Exception.Message)"; continue }
  $lat = $null; $lon = $null; $how = ''
  if ($override.ContainsKey($r.id)) {
    $lat = [double]$override[$r.id][0]; $lon = [double]$override[$r.id][1]; $how = 'override: ' + $override[$r.id][2]
  } else {
    $g = $null
    if ($r.address_ja) {
      $q = Get-CleanAddress ([string]$r.address_ja)
      $g = Find-Gsi $q
      if (-not $g) { $g = Find-Gsi ($q -replace '[0-9０-９\-－ー番地号丁目条]+$', '') }
    }
    # 都道府県が違う結果は使わない (例: 「南」だけが一致して北海道の町になる)
    if ($g -and $r.prefecture_ja -and -not $g.title.StartsWith([string]$r.prefecture_ja)) { $g = $null }
    if ($g -and -not $g.coarse) {
      $lat = $g.lat; $lon = $g.lon; $how = 'GSI address search: ' + $g.title
    } else {
      $o = Find-Osm ([string]$r.name_ja)
      if ($o) { $lat = $o.lat; $lon = $o.lon; $how = 'OpenStreetMap Nominatim: ' + $o.title }
      elseif ($g) { $lat = $g.lat; $lon = $g.lon; $how = 'GSI address search (municipality level only): ' + $g.title }
    }
  }
  # リフト券を共通の基準の「最安〜最高」にそろえる (raw/resorts_ticket_range.json)
  if ($ticket.ContainsKey($r.id)) {
    $tr = $ticket[$r.id]; $tk = $r.lift_ticket_1day_adult
    $tk.price_jpy = $tr.min
    $tk.price_max_jpy = $tr.max
    $tk.variable = ($null -ne $tr.min -and $tr.min -ne $tr.max)
    $tk | Add-Member -NotePropertyName range_basis_ja -NotePropertyValue $tr.basis_ja -Force
  } else {
    Write-Warning "no ticket range for $($r.id)"
  }
  if ($rename.ContainsKey($r.id) -and $rename[$r.id] -ne $r.name_ja) {
    $r | Add-Member -NotePropertyName former_name_ja -NotePropertyValue $r.name_ja -Force
    $r.name_ja = $rename[$r.id]
  }
  $r | Add-Member -NotePropertyName lat -NotePropertyValue $lat -Force
  $r | Add-Member -NotePropertyName lon -NotePropertyValue $lon -Force
  $r | Add-Member -NotePropertyName location_method -NotePropertyValue $how -Force
  if ($r.retrieved) { $retrieved += [string]$r.retrieved }
  $out += $r
  Write-Host ('{0,-22} {1,9} {2,9}  {3}' -f $r.id, $lat, $lon, $how)
}

$cacheObj = New-Object PSObject
foreach ($k in $cache.Keys) { $cacheObj | Add-Member -NotePropertyName $k -NotePropertyValue $cache[$k] }
[IO.File]::WriteAllText($cachePath, ($cacheObj | ConvertTo-Json -Depth 8), $utf8)

$latest = ($retrieved | Sort-Object -Descending | Select-Object -First 1)
$doc = [ordered]@{
  meta = [ordered]@{ retrieved = $latest; count = $out.Count; location = 'GSI address search (msearch.gsi.go.jp) from official addresses' }
  resorts = $out
}
New-Item -ItemType Directory -Force (Join-Path $Root 'data') | Out-Null
[IO.File]::WriteAllText((Join-Path $Root 'data\resorts.json'), ($doc | ConvertTo-Json -Depth 10 -Compress), $utf8)
Write-Host ("resorts: {0}" -f $out.Count)
