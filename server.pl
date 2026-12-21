#!/usr/bin/perl
# Minimal server for Macs without Python: http://localhost only, web/ and media/ only.
use strict; use warnings; use IO::Socket::INET; use FindBin;
my ($port, $open) = (8360, 1);
for (@ARGV) { if (/^\d+$/) { $port = $_ } elsif ($_ eq '--no-browser') { $open = 0 } }
my $base = $FindBin::RealBin; my $url = "http://localhost:$port";
my %type = (html => 'text/html; charset=utf-8', js => 'text/javascript; charset=utf-8', mp4 => 'video/mp4',
            wav => 'audio/wav', bin => 'application/octet-stream');
sub browser { return unless $open; system('open', '-a', 'Google Chrome', $url) == 0 or system('open', $url); }
my $srv = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $port, Listen => 64, ReuseAddr => 1);
if (!$srv) { print "\n  Port $port is already in use: the player may already be running.\n\n"; browser(); exit 1; }
if (-e "$base/media/iamf.mp4" && !(-e "$base/media/video.mp4" && -e "$base/media/ambisonic.wav")) {
  print "\n  Unpacking media/iamf.mp4 needs Python 3 and FFmpeg. With Homebrew: brew install python ffmpeg\n";
}
$| = 1; print "\n  Player: $url\n\n  To stop: Ctrl+C or close this window.\n\n"; browser();
print "  Phones cannot connect: that needs Python 3 (brew install python).\n\n";
$SIG{CHLD} = 'IGNORE'; $SIG{PIPE} = 'IGNORE';
while (1) {
  my $c = $srv->accept or next;
  my $pid = fork; if (!defined $pid || $pid) { close $c; next }
  close $srv; binmode $c;
  while (serve($c)) {} exit 0;
}
sub serve {
  my $c = shift; my %h; my $req = <$c>; return 0 unless defined $req;
  while (defined(my $l = <$c>)) { last if $l =~ /^\r?\n$/; $h{lc $1} = $2 if $l =~ /^([^:]+):\s*(.*?)\r?\n$/ }
  my ($m, $path) = $req =~ m{^(GET|HEAD) /([^ ?]*)} or return 0;
  $path = 'index.html' if $path eq '';
  my ($ext) = $path =~ /\.([a-z0-9]+)\z/; my $f;
  unless ($path =~ m{\A(?:media/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*\z} && $ext && $type{$ext} && open($f, '<:raw', $path =~ m{^media/} ? "$base/$path" : "$base/web/$path")) {
    print $c "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"; $c->flush; return 1;
  }
  my $size = -s $f; my ($a, $b, $st, $cr) = (0, $size - 1, '200 OK', '');
  if (($h{range} // '') =~ /^bytes=(\d*)-(\d*)$/ && "$1$2" ne '') {
    my ($x, $y) = ($1, $2);
    if ($x ne '') { $a = $x; $b = $y if $y ne '' && $y < $b } else { $a = $size > $y ? $size - $y : 0 }
    if ($a > $b) { print $c "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */$size\r\nContent-Length: 0\r\n\r\n"; $c->flush; return 1 }
    ($st, $cr) = ('206 Partial Content', "Content-Range: bytes $a-$b/$size\r\n");
  }
  my $left = $b - $a + 1;
  print $c "HTTP/1.1 $st\r\nContent-Type: $type{$ext}\r\nContent-Length: $left\r\nAccept-Ranges: bytes\r\nCache-Control: no-cache\r\n$cr\r\n";
  if ($m eq 'GET') {
    seek $f, $a, 0;
    while ($left > 0) { my $n = read $f, my $d, $left < 262144 ? $left : 262144; return 0 unless $n; print $c $d or return 0; $left -= $n }
  }
  $c->flush; return 1;
}
