# Lists visible top-level Windows windows with their client-area geometry.
# Read-only: performs no capture, activation, elevation, or input.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class RecorderWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);

  public class Info {
    public string hwnd; public string title; public string className;
    public int processId; public string executablePath;
    public int clientX; public int clientY; public int clientWidth; public int clientHeight;
    public bool visible; public bool minimized;
  }

  static string ExePath(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      StringBuilder sb = new StringBuilder(1024);
      uint size = (uint)sb.Capacity;
      return QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : "";
    } finally { CloseHandle(h); }
  }

  public static List<Info> List() {
    List<Info> result = new List<Info>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      StringBuilder title = new StringBuilder(512);
      StringBuilder cls = new StringBuilder(256);
      GetWindowText(hWnd, title, title.Capacity);
      GetClassName(hWnd, cls, cls.Capacity);
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      RECT cr; POINT p = new POINT(); p.X = 0; p.Y = 0;
      GetClientRect(hWnd, out cr);
      ClientToScreen(hWnd, ref p);
      Info info = new Info();
      info.hwnd = hWnd.ToInt64().ToString();
      info.title = title.ToString();
      info.className = cls.ToString();
      info.processId = (int)pid;
      info.executablePath = ExePath(pid);
      info.clientX = p.X; info.clientY = p.Y;
      info.clientWidth = cr.Right - cr.Left; info.clientHeight = cr.Bottom - cr.Top;
      info.visible = IsWindowVisible(hWnd);
      info.minimized = IsIconic(hWnd);
      result.Add(info);
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
'@
[RecorderWin]::List() | ForEach-Object {
  [pscustomobject]@{
    hwnd = $_.hwnd
    title = $_.title
    className = $_.className
    processId = $_.processId
    executablePath = $_.executablePath
    clientX = $_.clientX
    clientY = $_.clientY
    clientWidth = $_.clientWidth
    clientHeight = $_.clientHeight
    visible = $_.visible
    minimized = $_.minimized
  }
} | ConvertTo-Json -Compress -Depth 4
