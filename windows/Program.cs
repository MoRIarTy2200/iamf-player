// Local server for Windows: http://localhost:8360 on this computer, https on port 8443 for phones on the same network.
// It only exposes the web and media folders next to the program. With --local, phones cannot connect.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Program {
  static string root;
  static readonly Dictionary<string, string> Types = new Dictionary<string, string> {
    { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".mp4", "video/mp4" },
    { ".wav", "audio/wav" }, { ".bin", "application/octet-stream" } };

  static int Main(string[] args) {
    int port = 8360; bool open = true, phones = true;
    foreach (string a in args) { int n; if (int.TryParse(a, out n)) port = n; else if (a == "--no-browser") open = false; else if (a == "--local") phones = false; }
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
    Unpack.Prepare(Path.Combine(root, "media"));
    Console.WriteLine("\n  This computer:      " + url);
    if (phones) {
      try {
        IPAddress ip = LanAddress(); if (ip == null) throw new IOException("no network found");
        X509Certificate2 cert = Certificate(ip);
        TcpListener lan = new TcpListener(ip, HttpsPort); lan.Start(64);
        Background(() => Accept(lan, cert));
        Console.WriteLine("  Phone, same Wi-Fi:  https://" + ip + ":" + HttpsPort +
          "\n                      Chrome warns that the connection is not private: Advanced > Proceed." +
          "\n                      If Windows Firewall asks, allow access on private networks." +
          "\n                      Anyone on this network can open it. To prevent this, start with --local.");
      } catch (Exception e) { Console.WriteLine("  Phone, same Wi-Fi:  not available (" + e.Message + ")"); }
    }
    Console.WriteLine("\n  To stop the player, close this window.\n");
    if (phones) Background(Unpack.PrepareMobile);
    if (open) Browser(url);
    Accept(listener, null); return 0;
  }
  const int HttpsPort = 8443;
  static void Background(ThreadStart work) { Thread t = new Thread(work); t.IsBackground = true; t.Start(); }
  static void Accept(TcpListener listener, X509Certificate2 cert) {
    while (true) {
      TcpClient c;
      try { c = listener.AcceptTcpClient(); } catch (SocketException) { Thread.Sleep(100); continue; }   // e.g. the client gave up at once
      Background(() => Client(c, cert));
    }
  }
  static IPAddress LanAddress() {
    using (Socket s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp)) {
      try { s.Connect("192.0.2.1", 9); return ((IPEndPoint)s.LocalEndPoint).Address; }   // sends nothing
      catch (SocketException) { return null; }
    }
  }
  // Self-signed, one per address, kept in certs so that the phone only has to accept it once.
  static X509Certificate2 Certificate(IPAddress ip) {
    string dir = Path.Combine(root, "certs"), file = Path.Combine(dir, ip + ".pfx");
    if (File.Exists(file)) {
      X509Certificate2 old = new X509Certificate2(File.ReadAllBytes(file)); if (old.NotAfter > DateTime.Now.AddDays(1)) return old;
    }
    using (RSA rsa = RSA.Create()) {
      rsa.KeySize = 2048;
      var req = new CertificateRequest("CN=IAMF Player local", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
      var names = new SubjectAlternativeNameBuilder(); names.AddIpAddress(ip); names.AddDnsName("localhost"); req.CertificateExtensions.Add(names.Build());
      byte[] pfx; using (var c = req.CreateSelfSigned(DateTimeOffset.Now.AddDays(-1), DateTimeOffset.Now.AddDays(365))) pfx = c.Export(X509ContentType.Pfx);
      Directory.CreateDirectory(dir); File.WriteAllBytes(file, pfx);
      return new X509Certificate2(pfx);          // Windows needs the key to be reloaded this way
    }
  }
  static void Browser(string url) {
    try { Process.Start(new ProcessStartInfo("chrome.exe", url) { UseShellExecute = true }); }
    catch { try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { } }
  }
  static void Client(TcpClient c, X509Certificate2 cert) {
    using (c) {
      try {
        c.NoDelay = true; Stream net = c.GetStream();
        if (cert != null) {
          c.ReceiveTimeout = c.SendTimeout = 60000;
          SslStream tls = new SslStream(net); tls.AuthenticateAsServer(cert, false, SslProtocols.Tls12, false); net = tls;
        }
        Stream s = new BufferedStream(net, 8192); while (Serve(s)) { }
      } catch { }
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
