$uri = 'http://localhost:3000/upload'
$filepath = 'C:\Users\Ssai2\Money Mulling Web\Money Scratcher\sample.csv'
$bytes = [System.IO.File]::ReadAllBytes($filepath)
$content = New-Object System.Net.Http.MultipartFormDataContent
$fileContent = New-Object System.Net.Http.ByteArrayContent($bytes)
$fileContent.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('text/csv')
$content.Add($fileContent, 'file', 'sample.csv')
$client = New-Object System.Net.Http.HttpClient
$resp = $client.PostAsync($uri,$content).Result
$str = $resp.Content.ReadAsStringAsync().Result
$str | Out-File -FilePath 'C:\Users\Ssai2\Money Mulling Web\Money Scratcher\response.json' -Encoding utf8
Write-Output $str
