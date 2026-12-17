// Lucia native helper: Ctrl + Shift gesture watcher, focus-safe window capture and
// UI Automation form filling. Compiled at runtime by worker.ps1 (Add-Type).
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

public static class Desktop {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Bounds rect);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, int flags);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int code);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Bounds value, int size);

    struct Bounds { public int left, top, right, bottom; }

    // Visible frame (without the invisible resize border Windows 10/11 adds).
    public static Rectangle Rect(IntPtr window) {
        Bounds b;
        if (DwmGetWindowAttribute(window, 9, out b, Marshal.SizeOf(typeof(Bounds))) != 0 && !GetWindowRect(window, out b))
            throw new Exception("The source window closed.");
        return Rectangle.FromLTRB(b.left, b.top, b.right, b.bottom);
    }

    static Rectangle Outer(IntPtr window) {
        Bounds b;
        if (!GetWindowRect(window, out b)) throw new Exception("The source window closed.");
        return Rectangle.FromLTRB(b.left, b.top, b.right, b.bottom);
    }

    // PrintWindow renders the window off-screen, so the user's focus and z-order never change.
    // `area` is relative to the visible frame returned by Rect().
    public static Bitmap Capture(IntPtr window, Rectangle area) {
        if (IsIconic(window)) throw new Exception("Restore the minimized window first.");
        var outer = Outer(window);
        var frame = Rect(window);
        if (outer.Width * (long)outer.Height > 40000000 || outer.Width < 8 || outer.Height < 8)
            throw new Exception("Resize the source window and retry.");
        var crop = new Rectangle(frame.X - outer.X + area.X, frame.Y - outer.Y + area.Y, area.Width, area.Height);
        crop.Intersect(new Rectangle(Point.Empty, outer.Size));
        if (crop.Width < 4 || crop.Height < 4) throw new Exception("Select a larger region.");
        // A GPU-composed window can hand back a frame that was never presented (flat fill).
        // Re-grab briefly before giving up; a real window with content passes on the first try.
        for (int attempt = 0; ; attempt++) {
            var image = new Bitmap(outer.Width, outer.Height, PixelFormat.Format24bppRgb);
            try {
                using (var graphics = Graphics.FromImage(image)) {
                    var dc = graphics.GetHdc();
                    try {
                        // 2 = PW_RENDERFULLCONTENT: includes GPU-composed content (Chrome, VS Code, Terminal).
                        if (!PrintWindow(window, dc, 2)) throw new Exception("This window does not allow capture.");
                    } finally { graphics.ReleaseHdc(dc); }
                }
                var body = Rectangle.Intersect(crop, new Rectangle(0, Math.Min(outer.Height - 1, frame.Y - outer.Y + 48), outer.Width, outer.Height));
                if (attempt < 2 && body.Height > 24 && Flat(image, body)) { Thread.Sleep(90); continue; }
                return image.Clone(crop, PixelFormat.Format24bppRgb);
            } finally { image.Dispose(); }
        }
    }

    // True when the sampled area is a single flat colour (nothing rendered yet).
    static bool Flat(Bitmap image, Rectangle area) {
        var data = image.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try {
            int min = 765, max = 0;
            var row = new byte[Math.Abs(data.Stride)];
            int stepY = Math.Max(1, area.Height / 40), stepX = Math.Max(1, area.Width / 60);
            for (int y = 0; y < area.Height; y += stepY) {
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                for (int x = 0; x < area.Width; x += stepX) {
                    int v = row[x * 3] + row[x * 3 + 1] + row[x * 3 + 2];
                    if (v < min) min = v;
                    if (v > max) max = v;
                }
            }
            return max - min < 24;
        } finally { image.UnlockBits(data); }
    }

    // ---------------------------------------------------------------- gesture watcher
    // Observes modifier state only. No keystrokes are recorded, stored or swallowed.
    delegate IntPtr KeyObserver(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int kind, KeyObserver callback, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);

    static readonly KeyObserver observer = OnKey;
    static readonly BlockingCollection<string> events = new BlockingCollection<string>();
    static bool armed, cancelled;
    static readonly Stopwatch held = new Stopwatch();
    static int modifiers;
    static IntPtr gestureWindow;

    static bool Down(int key) { return GetAsyncKeyState(key) < 0; }

    static void Emit(string kind) {
        long handle = gestureWindow.ToInt64();
        events.Add("{\"event\":\"" + kind + "\",\"handle\":" + handle + ",\"duration\":" + held.ElapsedMilliseconds + "}");
    }

    static int Modifier(int vk) {
        switch (vk) {
            case 17: case 162: return 1;   // Ctrl / LCtrl
            case 163: return 2;            // RCtrl
            case 16: case 160: return 4;   // Shift / LShift
            case 161: return 8;            // RShift
            default: return 0;
        }
    }

    static IntPtr OnKey(int code, IntPtr message, IntPtr data) {
        if (code >= 0) {
            int vk = Marshal.ReadInt32(data);
            int mask = Modifier(vk);
            int msg = message.ToInt32();
            bool down = msg == 0x100 || msg == 0x104;
            if (down) modifiers |= mask; else modifiers &= ~mask;
            // Any other key while modifiers are held (Ctrl+Shift+T, Ctrl+Shift+Space…) cancels the gesture.
            if (mask == 0 && modifiers != 0 && down) {
                if (armed) { armed = false; Emit("discard"); }
                cancelled = true;
            }
            bool chord = (modifiers & 3) != 0 && (modifiers & 12) != 0;
            if (chord && !armed && !cancelled) {
                gestureWindow = GetForegroundWindow();
                cancelled = Down(18) || Down(91) || Down(92) || Down(1) || Down(2);
                armed = !cancelled;
                if (armed) { held.Restart(); Emit("press"); }
            } else if (!chord && armed) {
                armed = false;
                // A second chord can also be made by keeping one modifier down.
                Emit(cancelled ? "discard" : "release");
            }
            if (modifiers == 0) cancelled = false;
        }
        return CallNextHookEx(IntPtr.Zero, code, message, data);
    }

    public static void Watch() {
        new Thread(() => {
            foreach (var line in events.GetConsumingEnumerable()) { Console.WriteLine(line); Console.Out.Flush(); }
        }) { IsBackground = true }.Start();
        new Thread(() => {
            if (SetWindowsHookEx(13, observer, GetModuleHandle(null), 0) == IntPtr.Zero) {
                events.Add("{\"event\":\"hotkey-error\"}");
                return;
            }
            using (var timer = new System.Windows.Forms.Timer()) {
                timer.Interval = 20;
                timer.Tick += (sender, args) => {
                    if (!armed || cancelled) return;
                    if (Down(1) || Down(2)) { armed = false; cancelled = true; Emit("discard"); }
                };
                timer.Start();
                System.Windows.Forms.Application.Run();
            }
        }) { IsBackground = true }.Start();
    }

    // ---------------------------------------------------------------- browser + forms
    delegate bool WindowCallback(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);

    public static IntPtr[] Windows() {
        var result = new List<IntPtr>();
        EnumWindows((h, unused) => {
            if (IsWindowVisible(h) && GetWindowTextLength(h) > 0) result.Add(h);
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }

    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int length);

    static bool IsChromeWindow(IntPtr window) {
        var name = new System.Text.StringBuilder(128);
        if (GetClassName(window, name, name.Capacity) == 0 || name.ToString() != "Chrome_WidgetWin_1") return false;
        int pid;
        GetWindowThreadProcessId(window, out pid);
        try {
            using (var app = Process.GetProcessById(pid)) return app.ProcessName.Equals("chrome", StringComparison.OrdinalIgnoreCase);
        } catch (ArgumentException) { return false; }
    }

    public static bool ChromeInFront() {
        var hwnd = GetForegroundWindow();
        return IsChromeWindow(hwnd) && IsWindowVisible(hwnd) && !IsIconic(hwnd);
    }

    static void ActivateChrome(IntPtr window) {
        if (IsIconic(window)) ShowWindowAsync(window, 9); // SW_RESTORE
        if (SetForegroundWindow(window)) return;
        // A voice request originates in a background tray process. Share the
        // foreground input queue only for the duration of the focus change.
        uint current = GetCurrentThreadId();
        int pid;
        uint front = (uint)GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        if (front == 0 || current == front || !AttachThreadInput(current, front, true)) return;
        try {
            BringWindowToTop(window);
            SetForegroundWindow(window);
        } finally {
            AttachThreadInput(current, front, false);
        }
    }

    // Chrome hands new windows to its existing process. Wait for the actual
    // browser HWND, not the launcher process (which usually exits at once).
    public static bool FocusChrome(IntPtr[] before) {
        var previous = new HashSet<IntPtr>(before);
        var clock = Stopwatch.StartNew();
        while (clock.ElapsedMilliseconds < 6500) {
            var foreground = GetForegroundWindow();
            if (!previous.Contains(foreground) && ChromeInFront()) return true;
            foreach (var window in Windows()) {
                if (previous.Contains(window) || !IsChromeWindow(window)) continue;
                ActivateChrome(window);
                break;
            }
            Thread.Sleep(100);
        }
        return false;
    }

    // Inspect the browser tab strip without switching tabs or loading pages.
    public static string[] TabNames(IntPtr window) {
        var root = AutomationElement.FromHandle(window);
        var names = new List<string>();
        var strip = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Tab));
        if (strip != null) {
            foreach (AutomationElement tab in strip.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem))) {
                names.Add(tab.Current.Name);
            }
        }
        return names.ToArray();
    }

    // Core Audio COM interfaces must retain the native method order.
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class DeviceEnumerator {}

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDeviceEnumerator {
        void EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
        void GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDevice {
        void Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IEndpointVolume {
        void RegisterControlChangeNotify(IntPtr client);
        void UnregisterControlChangeNotify(IntPtr client);
        void GetChannelCount(out uint count);
        void SetMasterVolumeLevel(float db, IntPtr context);
        void SetMasterVolumeLevelScalar(float level, IntPtr context);
        void GetMasterVolumeLevel(out float db);
        void GetMasterVolumeLevelScalar(out float level);
    }

    public static int AdjustVolume(int delta, bool preview) {
        if (delta != 5 && delta != -5) throw new ArgumentException("Expected a five point volume adjustment.");
        var enumerator = (IDeviceEnumerator)new DeviceEnumerator();
        IDevice speakers = null;
        object instance = null;
        try {
            enumerator.GetDefaultAudioEndpoint(0, 1, out speakers); // render, multimedia
            Guid iid = typeof(IEndpointVolume).GUID;
            speakers.Activate(ref iid, 23, IntPtr.Zero, out instance);
            var volume = (IEndpointVolume)instance;
            float current;
            volume.GetMasterVolumeLevelScalar(out current);
            int next = Math.Max(0, Math.Min(100, (int)Math.Round(current * 100) + delta));
            if (!preview) volume.SetMasterVolumeLevelScalar(next / 100f, IntPtr.Zero);
            return next;
        } finally {
            if (instance != null) Marshal.ReleaseComObject(instance);
            if (speakers != null) Marshal.ReleaseComObject(speakers);
            Marshal.ReleaseComObject(enumerator);
        }
    }

    static string ValueOf(AutomationElement element) {
        object value;
        return element.TryGetCurrentPattern(ValuePattern.Pattern, out value) ? ((ValuePattern)value).Current.Value : "";
    }

    // Stay within the active search document and choose only a YouTube watch
    // link. Skip ads, channel pages, playlists, Shorts and navigation buttons.
    public static string MediaResult(IntPtr hwnd, string expected, bool preview) {
        var root = AutomationElement.FromHandle(hwnd);
        var page = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
        if (page == null) return "loading";
        var address = ValueOf(page);
        if (address != expected && !address.StartsWith(expected + "&", StringComparison.Ordinal)) return "waiting";
        var music = expected.StartsWith("https://music.youtube.com/");
        bool liked = expected == "https://music.youtube.com/playlist?list=LM";
        var prefix = music ? "https://music.youtube.com/watch?v=" : "https://www.youtube.com/watch?v=";
        var controls = page.FindAll(TreeScope.Descendants, new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)));
        if (liked) {
            foreach (AutomationElement button in controls) {
                var state = button.Current;
                if (state.ControlType != ControlType.Button || !state.IsEnabled || state.IsOffscreen) continue;
                // Exclude the persistent player controls along the bottom.
                if (state.BoundingRectangle.Top >= page.Current.BoundingRectangle.Bottom - 80) continue;
                if (!Regex.IsMatch(state.Name, @"^Play( all| playlist| Liked Music)?$", RegexOptions.IgnoreCase)) continue;
                object play;
                if (!button.TryGetCurrentPattern(InvokePattern.Pattern, out play)) continue;
                if (hwnd != GetForegroundWindow() || ValueOf(page) != address) return "changed";
                if (!preview) ((InvokePattern)play).Invoke();
                return preview ? "play button" : "opened";
            }
            return "playlist unavailable";
        }
        foreach (AutomationElement link in controls) {
            var info = link.Current;
            if (!info.IsEnabled) continue;
            string url = ValueOf(link);
            bool watch = url.StartsWith(prefix, StringComparison.Ordinal) && Regex.IsMatch(url.Substring(prefix.Length), @"^[A-Za-z0-9_-]{11}(&|$)");
            bool song = music && info.ControlType == ControlType.Button && Regex.IsMatch(info.Name, @"^Play (?!all|next|radio|shuffle|queue|video).+", RegexOptions.IgnoreCase);
            if (!watch && !song) continue;
            object invoke;
            if (!link.TryGetCurrentPattern(InvokePattern.Pattern, out invoke)) continue;
            if (hwnd != GetForegroundWindow() || ValueOf(page) != address) return "changed";
            if (!preview) ((InvokePattern)invoke).Invoke();
            return preview ? (watch ? "video link" : "play button") : "opened";
        }
        return "searching";
    }

    public static string BrowserInfo(IntPtr window) {
        var root = AutomationElement.FromHandle(window);
        var bar = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ToolBar));
        if (bar == null) return root.Current.Name;
        string info = bar.Current.Name;
        foreach (AutomationElement element in bar.FindAll(TreeScope.Descendants, Condition.TrueCondition)) {
            info += " " + element.Current.Name;
            object pattern;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) info += " " + ((ValuePattern)pattern).Current.Value;
        }
        return info;
    }

    static readonly Dictionary<string, string> Labels = new Dictionary<string, string> {
        {"name", "full name|name|your name|full legal name|applicant name"},
        {"first", "first name|given name|first"},
        {"last", "last name|surname|family name|last"},
        {"email", "email|e-mail|email address|work email|your email"},
        {"phone", "mobile|mobile number|phone|phone number|telephone|contact number"},
        {"team", "team|organization|organisation|company|company name|college|university|institution"},
        {"role", "role|job title|title|designation|position"},
        {"city", "city|town"},
        {"country", "country"},
        {"website", "website|portfolio|linkedin|github|url"},
    };

    static string Clean(string text) {
        return Regex.Replace((text ?? "").ToLowerInvariant(), @"[\*:\(\)]|\brequired\b|\boptional\b", "").Trim();
    }

    static Dictionary<string, AutomationElement> Fields(IntPtr window) {
        var fields = new Dictionary<string, AutomationElement>();
        var root = AutomationElement.FromHandle(window);
        var isEdit = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
        AutomationElementCollection edits = null;
        // Chromium (Chrome, Edge, Electron) builds its accessibility tree only after the first
        // UI Automation request, so the first look can be empty. Give it a moment to appear.
        for (int attempt = 0; attempt < 8; attempt++) {
            var page = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document)) ?? root;
            edits = page.FindAll(TreeScope.Descendants, isEdit);
            if (edits.Count > 0) break;
            Thread.Sleep(150);
        }
        foreach (AutomationElement field in edits) {
            var info = field.Current;
            if (info.IsPassword || info.IsOffscreen || !info.IsEnabled) continue;
            string name = Clean(info.Name);
            if (name.Length == 0) name = Clean(info.HelpText);
            foreach (var pair in Labels) {
                if (!Regex.IsMatch(name, "^(" + pair.Value + ")$")) continue;
                if (!fields.ContainsKey(pair.Key)) fields.Add(pair.Key, field);
                break;
            }
        }
        return fields;
    }

    // operation: inspect (list fillable keys) | fill (type values into empty fields) | restore (clear values Lucia typed)
    public static string[] Fill(IntPtr window, Dictionary<string, string> profile, string operation) {
        var result = new List<string>();
        string page = BrowserInfo(window);
        var fields = Fields(window);
        var changes = new Dictionary<string, ValuePattern>();
        bool undo = operation == "restore";
        foreach (var pair in fields) {
            object pattern;
            if (!profile.ContainsKey(pair.Key) || !pair.Value.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) continue;
            var value = (ValuePattern)pattern;
            string expected = undo ? profile[pair.Key] : "";
            if (value.Current.IsReadOnly || value.Current.Value != expected) continue;
            changes.Add(pair.Key, value);
            result.Add(pair.Key);
        }
        if (operation == "inspect") return result.ToArray();
        if (changes.Count != profile.Count) throw new Exception("The form changed. Review it again before filling.");
        foreach (var change in changes) {
            if (BrowserInfo(window) != page) throw new Exception("The page changed. Check the fields already filled.");
            if (fields[change.Key].Current.IsPassword) throw new Exception("Refusing to type into a password field.");
            change.Value.SetValue(undo ? "" : profile[change.Key]);
        }
        return result.ToArray();
    }
}
