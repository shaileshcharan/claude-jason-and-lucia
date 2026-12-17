# Lucia Windows worker. One JSON request per stdin line, one JSON reply per stdout line.
# Events (hotkey gestures) are written as {"event":...} lines by Desktop.cs.
param([switch]$Check, [int]$FixturePid)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = Split-Path $PSScriptRoot -Parent

function Send-Result($object) { [Console]::WriteLine(($object | ConvertTo-Json -Depth 6 -Compress)) }

function Wait-WinRT($operation, $type) {
    $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

# ------------------------------------------------------------------ GPU OCR sidecar (RapidOCR + DirectML)
function Start-GpuOcr {
    $python = Join-Path $root '.ocr\Scripts\python.exe'
    if (!(Test-Path $python)) { return }
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $python
    $info.Arguments = '-X utf8 "' + (Join-Path $root 'python\ocr.py') + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $script:gpu = [Diagnostics.Process]::Start($info)
    $script:gpu.StandardError.ReadToEndAsync() | Out-Null
    $script:gpuReady = $script:gpu.StandardOutput.ReadLineAsync()
    $script:gpuPending = $null
}

function Test-Gpu {
    return $script:gpu -and !$script:gpu.HasExited -and $script:gpuReady.IsCompleted -and
        (!$script:gpuPending -or $script:gpuPending.IsCompleted)
}

# ------------------------------------------------------------------ OCR
# Both engines are local. Windows OCR runs in-process while the GPU reads the same frame;
# the GPU answer wins when it arrives inside the budget, otherwise Windows answers alone.
function Read-Image($bitmap, $mode) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $stream = New-Object IO.MemoryStream
    $software = $null
    try {
        $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Bmp)
        $gpuTask = $null
        $useGpu = $mode -ne 'Windows' -and (Test-Gpu) -and ($bitmap.Width * $bitmap.Height -le 4200000)
        if ($useGpu) {
            if ($script:gpuPending -and $script:gpuPending.IsCompleted) { $script:gpuPending = $null }
            $script:gpu.StandardInput.WriteLine([Convert]::ToBase64String($stream.ToArray()))
            $script:gpu.StandardInput.Flush()
            $gpuTask = $script:gpu.StandardOutput.ReadLineAsync()
            $script:gpuPending = $gpuTask
        }
        $lines = @()
        $backend = 'Windows OCR'
        if ($mode -ne 'GPU' -or !$gpuTask) {
            $stream.Position = 0
            $random = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
            $decoder = Wait-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($random)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $software = Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            $result = Wait-WinRT ($script:engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult])
            $lines = @(foreach ($line in @($result.Lines)) {
                $words = @($line.Words)
                $first = $words[0].BoundingRect
                $bottom = 0; $right = 0
                foreach ($w in $words) {
                    $bottom = [Math]::Max($bottom, $w.BoundingRect.Y + $w.BoundingRect.Height)
                    $right = [Math]::Max($right, $w.BoundingRect.X + $w.BoundingRect.Width)
                }
                [ordered]@{ text = $line.Text; x = [int]$first.X; y = [int]$first.Y; width = [int]($right - $first.X); height = [int]($bottom - $first.Y) }
            })
        }
        if ($gpuTask) {
            $budget = if ($mode -eq 'GPU') { 4000 } else { [Math]::Max(10, 260 - $timer.ElapsedMilliseconds) }
            if ($gpuTask.Wait([int]$budget)) {
                $script:gpuPending = $null
                $answer = $gpuTask.Result | ConvertFrom-Json
                if ($answer -and @($answer.lines).Count -ge [Math]::Max(1, [int]($lines.Count * 0.6))) {
                    $lines = @($answer.lines)
                    $backend = 'GPU OCR'
                }
            }
        }
        return @{ lines = @($lines); ms = $timer.ElapsedMilliseconds; backend = $backend; width = $bitmap.Width; height = $bitmap.Height }
    } finally {
        if ($software) { $software.Dispose() }
        $stream.Dispose()
    }
}

# ------------------------------------------------------------------ privacy-checked target
$script:deny = '(?i)1password|bitwarden|keepass|lastpass|dashlane|proton.?pass|nordpass|enpass|roboform|keeper|\bpasswords?\b|credential manager|incognito|inprivate|private (browsing|window|tab)|online banking|net ?banking|\bbank\b|paypal|venmo|paytm|phonepe|google pay|razorpay|stripe\.com/dashboard|chase\.com|hdfc|icici|axis ?bank|kotak|sbi\.|onlinesbi|credit card|wallet|coinbase|binance|metamask|\.env\b|id_rsa'
$script:browsers = '^(chrome|msedge|firefox|brave|opera|vivaldi|arc|zen|librewolf)$'

function Get-Target($request) {
    $handle = [Desktop]::GetForegroundWindow()
    if ($request.handle) { $handle = [IntPtr]([long]$request.handle) }
    if ($handle -eq [IntPtr]::Zero) { throw 'No active window.' }
    $processId = 0
    [void][Desktop]::GetWindowThreadProcessId($handle, [ref]$processId)
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (!$process) { throw 'The source window closed.' }
    $name = $process.ProcessName
    if ($FixturePid -and $processId -ne $FixturePid) { throw 'Wrong test fixture.' }
    $title = ''
    try { $title = [Windows.Automation.AutomationElement]::FromHandle($handle).Current.Name } catch {}
    $identity = "$name $title"
    $page = ''
    if ($name -match $script:browsers) { try { $page = [Desktop]::BrowserInfo($handle) } catch {} }
    $full = "$identity $page"
    if ($full -match $script:deny) {
        $hit = $Matches[0].ToLowerInvariant()
        $what = if ($hit -match 'incognito|inprivate|private') { 'a private browsing window' }
            elseif ($hit -match '\.env|id_rsa') { 'a secrets file' }
            elseif ($hit -match 'pass|keep|lastpass|dashlane|keeper|roboform|enpass|credential') { 'a password manager' }
            else { 'a banking or payments window' }
        return @{ blocked = $true; reason = "Privacy shield: this looks like $what, so Lucia skipped it."; app = $name }
    }
    foreach ($word in @($request.block)) {
        if ($word -and $full.IndexOf([string]$word, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            return @{ blocked = $true; reason = "Blocked by your privacy list ($word)."; app = $name }
        }
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    $stamp = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity)))
    if ($request.stamp -and $request.stamp -ne $stamp) { throw 'The window changed. Capture again.' }
    $rect = [Desktop]::Rect($handle)
    return @{ handle = $handle.ToInt64(); stamp = $stamp; app = $name; title = $title; page = $page
              x = $rect.X; y = $rect.Y; width = $rect.Width; height = $rect.Height; blocked = $false }
}

# ------------------------------------------------------------------ requests
function Invoke-Request($request) {
    switch ($request.op) {
        'workspace' {
            $names = foreach ($window in [Desktop]::Windows()) {
                try {
                    $target = Get-Target @{ handle = $window.ToInt64(); block = $request.block }
                    if ($target.blocked -or !$target.title -or $target.app -match '^(electron|Lucia|TextInputHost)$') { continue }
                    "$($target.app) - $($target.title)"
                    if ($target.app -match $script:browsers) {
                        foreach ($tab in [Desktop]::TabNames($window)) {
                            if (!$tab -or $tab -match $script:deny) { continue }
                            $skip = $false
                            foreach ($word in @($request.block)) {
                                if ($word -and $tab.IndexOf($word, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $skip = $true }
                            }
                            if (!$skip) { "$($target.app) tab - $tab" }
                        }
                    }
                } catch { continue }
            }
            return @{ names = @($names) }
        }
        'volume' {
            return [Desktop]::AdjustVolume([int]$request.delta, [bool]($FixturePid -or $request.preview))
        }
        'desktop' {
            if (!$FixturePid) { (New-Object -ComObject Shell.Application).MinimizeAll() }
            return 'Desktop'
        }
        { $_ -in 'chrome','youtube','google','news','openai','chatgpt','video','music' } {
            $query = [string]$request.query
            if ($query.Length -gt 512) { throw 'Try a shorter search.' }
            $encoded = [Uri]::EscapeDataString($query)
            $url = switch ($request.op) {
                'chrome' { 'chrome://newtab/' }
                'news' { "https://www.google.com/search?q=$encoded&tbm=nws" }
                'openai' { 'https://openai.com/' }
                'chatgpt' { 'https://chatgpt.com/' }
                'youtube' { 'https://www.youtube.com/' }
                'google' { "https://www.google.com/search?q=$encoded" }
                'video' { "https://www.youtube.com/results?search_query=$encoded" }
                'music' {
                    if (!$query) { 'https://music.youtube.com/playlist?list=LM' }
                    else { "https://music.youtube.com/search?q=$encoded" }
                }
            }
            if (!$FixturePid) {
                $chrome = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) |
                    Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' } |
                    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
                if (!$chrome) { throw 'Google Chrome is not installed in a standard location.' }
                $newWindow = $request.op -eq 'chrome' -or ![Desktop]::ChromeInFront()
                if ($newWindow) {
                    $before = [Desktop]::Windows()
                    Start-Process -FilePath $chrome -ArgumentList @('--new-window', $url)
                    if (![Desktop]::FocusChrome($before)) { throw 'Chrome was launched but Windows did not bring the new window to the front.' }
                } else {
                    Start-Process -FilePath $chrome -ArgumentList $url
                }
            }
            return $url
        }
        'media-result' {
            if ($FixturePid) { return 'opened' }
            $target = Get-Target @{ block = $request.block }
            if ($target.blocked -or $target.app -ne 'chrome') { return 'waiting' }
            try { return [Desktop]::MediaResult([IntPtr]$target.handle, $request.url, [bool]$request.preview) }
            catch { return 'loading' }
        }
        'probe' {
            $sample = New-Object Drawing.Bitmap(620, 160)
            $g = [Drawing.Graphics]::FromImage($sample)
            $g.Clear([Drawing.Color]::White)
            $g.DrawString('Hello Lucia 2026', (New-Object Drawing.Font('Segoe UI', 34)), [Drawing.Brushes]::Black, 15, 30)
            $g.Dispose()
            try { return Read-Image $sample $request.ocr } finally { $sample.Dispose() }
        }
        'speak' {
            if (!$script:speaker) {
                Add-Type -AssemblyName System.Speech
                $script:speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
                $script:speaker.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female)
            }
            $script:speaker.SpeakAsyncCancelAll()
            if ($request.text) { [void]$script:speaker.SpeakAsync(($request.text -replace '(?i)\bluc[ií]a\b', 'Loo-SEE-ah')) }
            return 'ok'
        }
        'gpu' { return @{ ready = [bool](Test-Gpu) } }
    }
    $target = Get-Target $request
    if ($target.blocked -or $request.op -eq 'target') { return $target }
    $hwnd = [IntPtr]$target.handle
    if ($request.op -in 'inspect', 'fill', 'restore') {
        $profile = New-Object 'System.Collections.Generic.Dictionary[string,string]'
        foreach ($field in $request.profile.PSObject.Properties) { if ($field.Value) { $profile.Add($field.Name, [string]$field.Value) } }
        return @{ fields = @([Desktop]::Fill($hwnd, $profile, $request.op)) }
    }
    if ($request.op -ne 'capture') { throw "Unknown operation $($request.op)." }
    $area = New-Object Drawing.Rectangle(0, 0, $target.width, $target.height)
    if ($request.area) {
        $a = $request.area
        $area = New-Object Drawing.Rectangle([int]$a.x, [int]$a.y, [int]$a.width, [int]$a.height)
    }
    $grab = [Diagnostics.Stopwatch]::StartNew()
    $image = [Desktop]::Capture($hwnd, $area)
    $target.grabMs = $grab.ElapsedMilliseconds
    try {
        $target.ocr = Read-Image $image $request.ocr
        $target.focus = [Desktop]::GetForegroundWindow().ToInt64()
        return $target
    } finally { $image.Dispose() }
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime, System.Drawing, System.Windows.Forms, WindowsBase, UIAutomationClient, UIAutomationTypes
$refs = @('System.Drawing', 'System.Windows.Forms', 'System.Core',
    [Windows.Automation.AutomationElement].Assembly.Location,
    [Windows.Automation.AutomationElementIdentifiers].Assembly.Location,
    [Windows.Rect].Assembly.Location)
Add-Type -Path (Join-Path $PSScriptRoot 'Desktop.cs') -ReferencedAssemblies $refs
[void][Desktop]::SetProcessDpiAwarenessContext([IntPtr](-4))
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$script:engine = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]::TryCreateFromUserProfileLanguages()
if (!$script:engine) { throw 'Install a Windows OCR language pack (Settings > Time & language > Language).' }
$script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1

if ($Check) {
    Send-Result (Invoke-Request @{ op = 'probe'; ocr = 'Windows' })
    try { Start-GpuOcr; if ($script:gpuReady.Wait(60000)) { Send-Result (Invoke-Request @{ op = 'probe'; ocr = 'GPU' }) } } catch { Send-Result @{ gpu = $_.Exception.Message } }
    exit
}
try { Start-GpuOcr } catch { $script:gpu = $null }
[Desktop]::Watch()
Send-Result @{ event = 'ready' }
while ($null -ne ($line = [Console]::ReadLine())) {
    $request = $null
    try {
        $request = $line | ConvertFrom-Json
        Send-Result @{ id = $request.id; data = (Invoke-Request $request) }
    } catch {
        Send-Result @{ id = $request.id; error = $_.Exception.Message }
    }
}
if ($script:gpu -and !$script:gpu.HasExited) { $script:gpu.Kill() }
