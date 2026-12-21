// Minimal server for Windows: http://localhost only, and only the web and media folders next to the program.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Program {
  static string root;
  static readonly Dictionary<string, string> Types = new Dictionary<string, string> {
    { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".mp4", "video/mp4" },
    { ".wav", "audio/wav" } };

  static int Main(string[] args) {
    int port = 8360; bool open = true, mobile = false;
    foreach (string a in args) { int n; if (int.TryParse(a, out n)) port = n; else if (a == "--no-browser") open = false; else if (a == "--mobile") mobile = true; }
    string url = "http://localhost:" + port;
    root = AppDomain.CurrentDomain.BaseDirectory;
    if (!File.Exists(Path.Combine(root, "web", "index.html"))) {
      Console.WriteLine("\n  The web folder is missing. Extract the whole zip first: right click > Extract All.\n\n  Press Enter to close.");
      Console.ReadLine(); return 1;
    }
    TcpListener listener = new TcpListener(IPAddress.Loopback, port);
    try { listener.Start(64); }
    catch (SocketException) {
      Console.WriteLine("\n  Port " + port + " is already in use: the player may already be running.\n\n  Press Enter to close.");
      if (open) Browser(url); Console.ReadLine(); return 1;
    }
    Unpack.Prepare(Path.Combine(root, "media"), mobile);
    Console.WriteLine("\n  Player: " + url + "\n\n  To stop the player, close this window.\n");
    if (open) Browser(url);
    while (true) {
      TcpClient c = listener.AcceptTcpClient();
      Thread t = new Thread(Client); t.IsBackground = true; t.Start(c);
    }
  }
  static void Browser(string url) {
    try { Process.Start(new ProcessStartInfo("chrome.exe", url) { UseShellExecute = true }); }
    catch { try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { } }
  }
  static void Client(object o) {
    using (TcpClient c = (TcpClient)o) {
      try { c.NoDelay = true; Stream s = new BufferedStream(c.GetStream(), 8192); while (Serve(s)) { } } catch { }
    }
  }
  static string Line(Stream s) {
    StringBuilder b = new StringBuilder(); int x;
    while ((x = s.ReadByte()) != '\n') { if (x < 0 || b.Length > 16384) return null; if (x != '\r') b.Append((char)x); }
    return b.ToString();
  }
  static void Head(Stream s, string status, string extra, long length) {
    byte[] h = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\n" + extra + "Content-Length: " + length + "\r\n\r\n");
    s.Write(h, 0, h.Length); s.Flush();
  }
  static bool Serve(Stream s) {
    string req = Line(s); if (req == null) return false;
    string range = "", l;
    while ((l = Line(s)) != "") { if (l == null) return false; if (l.StartsWith("range:", StringComparison.OrdinalIgnoreCase)) range = l.Substring(6).Trim(); }
    Match m = Regex.Match(req, "^(GET|HEAD) /([^ ?]*)"); if (!m.Success) return false;
    string name = m.Groups[2].Value, type = "", path = null; if (name == "") name = "index.html";
    if (Regex.IsMatch(name, @"\A(media/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*\z") && Types.TryGetValue(Path.GetExtension(name), out type))
      path = Path.Combine(root, name.StartsWith("media/") ? "" : "web", name.Replace('/', Path.DirectorySeparatorChar));
    if (path == null || !File.Exists(path)) { Head(s, "404 Not Found", "", 0); return true; }
    using (FileStream f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) {
      long size = f.Length, a = 0, b = size - 1; string status = "200 OK", extra = "";
      Match r = Regex.Match(range, @"^bytes=(\d*)-(\d*)$");
      if (r.Success && r.Groups[1].Value + r.Groups[2].Value != "") {
        string x = r.Groups[1].Value, y = r.Groups[2].Value;
        if (x != "") { a = long.Parse(x); if (y != "") b = Math.Min(b, long.Parse(y)); } else a = Math.Max(0, size - long.Parse(y));
        if (a > b) { Head(s, "416 Range Not Satisfiable", "Content-Range: bytes */" + size + "\r\n", 0); return true; }
        status = "206 Partial Content"; extra = "Content-Range: bytes " + a + "-" + b + "/" + size + "\r\n";
      }
      long left = b - a + 1;
      Head(s, status, "Content-Type: " + type + "\r\nAccept-Ranges: bytes\r\nCache-Control: no-cache\r\n" + extra, left);
      if (m.Groups[1].Value == "HEAD") return true;
      byte[] d = new byte[262144]; f.Seek(a, SeekOrigin.Begin);
      while (left > 0) { int n = f.Read(d, 0, (int)Math.Min(left, d.Length)); if (n <= 0) return false; s.Write(d, 0, n); left -= n; }
      s.Flush(); return true;
    }
  }
}
