package uk.dimirror.nrs;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.*;
import android.print.*;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;

/** The hotel's program as an app: the site itself, whose pages follow from who has signed in, plus Listener's notifications. */
public class MainActivity extends Activity {
  private static final int FILE = 1;
  private String site;
  private WebView web;
  private View offline;
  private boolean failed;
  private ValueCallback<Uri[]> picking;

  @SuppressLint("SetJavaScriptEnabled")
  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    site = getString(R.string.site);
    FrameLayout box = new FrameLayout(this);
    web = new WebView(this);
    web.setBackgroundColor(getColor(R.color.back));
    box.addView(web);
    box.addView(offline = offlineView());
    setContentView(box);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setMediaPlaybackRequiresUserGesture(false); // the sound of a new alert
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setTextZoom(100);
    s.setUserAgentString(s.getUserAgentString() + " NRSApp/3");
    CookieManager.getInstance().setAcceptCookie(true);
    web.setWebViewClient(new Pages());
    web.setWebChromeClient(new Asking());
    web.setDownloadListener((url, ua, disposition, mime, size) -> download(url, disposition, mime));
    web.addJavascriptInterface(new Phone(), "NRSPhone"); // only the program's own pages open here (Pages)
    if (state != null) web.restoreState(state);
    if (web.getUrl() == null) web.loadUrl(site + "/" + hash(getIntent()));
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 2);
    } else askBattery();
  }

  /** Only addresses inside the program: "#/pos". */
  private String hash(Intent i) {
    String u = i == null ? null : i.getStringExtra("url");
    return u != null && u.matches("#/[a-z\\-/0-9?=&]*") ? u : "";
  }

  @Override protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    String h = hash(i);
    if (!h.isEmpty()) web.evaluateJavascript("location.hash='" + h + "'", null);
  }

  @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) { if (code == 2) askBattery(); }

  /** Phones put quiet apps to sleep, and an order would then be heard of late. Asked once. */
  @SuppressLint("BatteryLife")
  private void askBattery() {
    SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE);
    if (p.getBoolean("asked", false) || getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())) return;
    p.edit().putBoolean("asked", true).apply();
    try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (ActivityNotFoundException e) { /* no such window here */ }
  }

  /** A phone whose notifications are turned down is not heard, whatever the sound. Asked once a day; one silenced on purpose is let be. */
  private void askVolume() {
    AudioManager a = getSystemService(AudioManager.class);
    SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE);
    int max = a.getStreamMaxVolume(AudioManager.STREAM_NOTIFICATION);
    long day = System.currentTimeMillis() / 86400000L;
    if (a.getRingerMode() != AudioManager.RINGER_MODE_NORMAL || a.getStreamVolume(AudioManager.STREAM_NOTIFICATION) * 10 >= max * 7
      || !p.getBoolean("asked", false) || p.getLong("volume", 0) == day) return; // the first opening has its own questions
    p.edit().putLong("volume", day).apply();
    AlertDialog ask = new AlertDialog.Builder(this).setTitle("Bildiriş səsi zəifdir").setMessage("Telefonda bildirişlərin səsi azaldılıb, sifariş gələndə eşitməyə bilərsiniz.")
      .setNegativeButton("Qalsın", null).setPositiveButton("Səsi artır", (d, w) -> {
        try { a.setStreamVolume(AudioManager.STREAM_NOTIFICATION, max, AudioManager.FLAG_SHOW_UI | AudioManager.FLAG_PLAY_SOUND); } catch (SecurityException e) { say("Telefon icazə vermədi, səsi özünüz artırın"); }
      }).show();
    for (int b : new int[] { AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE }) ask.getButton(b).setAllCaps(false); // capitals would lose the dot of "i"
  }

  @Override protected void onResume() { super.onResume(); askVolume(); web.onResume(); Listener.appOpen = true; Listener.start(this); if (failed) retry(); }
  @Override protected void onPause() { super.onPause(); web.onPause(); Listener.appOpen = false; CookieManager.getInstance().flush(); Listener.start(this); } // may have just signed in
  @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); web.saveState(b); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
  /** Back closes what is open on the page (a window, the menu: js/mobile.js) before it leaves the page. */
  @Override public void onBackPressed() {
    web.evaluateJavascript("!!(window.nrsBack && nrsBack())", done -> {
      if ("true".equals(done)) return;
      if (web.canGoBack()) web.goBack(); else moveTaskToBack(true);
    });
  }

  @Override protected void onActivityResult(int code, int result, Intent data) {
    if (code == FILE && picking != null) { picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data)); picking = null; }
  }

  private static final String XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  private void say(String s) { runOnUiThread(() -> Toast.makeText(this, s, Toast.LENGTH_LONG).show()); }

  /** Into the phone's Downloads. Returns its address there, or null on a phone too old to have one. */
  private Uri keep(String name, String mime, InputStream in) throws IOException {
    if (Build.VERSION.SDK_INT < 29) { // the public folder needs a permission there: the app's own, shown in "Downloads" all the same
      File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name);
      try (OutputStream o = new FileOutputStream(f)) { copy(in, o); }
      getSystemService(DownloadManager.class).addCompletedDownload(name, name, true, mime, f.getPath(), Math.max(1, f.length()), true);
      return null;
    }
    ContentValues v = new ContentValues();
    v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
    v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
    v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
    Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
    try (OutputStream o = getContentResolver().openOutputStream(u)) { copy(in, o); } catch (IOException e) { getContentResolver().delete(u, null, null); throw e; } // no half files
    return u;
  }
  private static void copy(InputStream in, OutputStream out) throws IOException {
    byte[] part = new byte[65536];
    for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
  }

  /** A file only a signed-in person gets (a copy of the database): fetched with the page's cookie. */
  private void download(String url, String disposition, String mime) {
    if (!url.startsWith(site + "/api/")) { outside(Uri.parse(url)); return; }
    String name = URLUtil.guessFileName(url, disposition, mime);
    say("Yüklənir: " + name);
    new Thread(() -> {
      try {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
          c.setConnectTimeout(15000); c.setReadTimeout(60000); c.setInstanceFollowRedirects(false);
          c.setRequestProperty("Cookie", String.valueOf(CookieManager.getInstance().getCookie(site)));
          if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
          try (InputStream in = c.getInputStream()) { keep(name, mime, in); }
        } finally { c.disconnect(); }
        say("Yükləmələr qovluğuna yazıldı: " + name);
      } catch (IOException | RuntimeException e) { say("Fayl yüklənmədi, yenidən yoxlayın"); }
    }).start();
  }

  /** What a page can't do inside an app: keep a file it made itself, and print. */
  private class Phone {
    @JavascriptInterface public void save(String file, String base64) {
      String name = file.replaceAll("[\\\\/:*?\"<>|]", "-");
      try {
        Uri u = keep(name, XLSX, new ByteArrayInputStream(android.util.Base64.decode(base64, android.util.Base64.DEFAULT)));
        say("Yükləmələr qovluğuna yazıldı: " + name);
        if (u != null) try {
          startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(u, XLSX).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (ActivityNotFoundException e) { /* nothing here opens Excel files: it is in Downloads */ }
      } catch (IOException | RuntimeException e) { say("Fayl yazılmadı"); }
    }
    /** The phone's own bars above and under the page in the page's colours (js/mobile.js), light or dark. */
    @JavascriptInterface public void bars(int top, int bottom, boolean light) {
      runOnUiThread(() -> {
        getWindow().setStatusBarColor(top);
        if (Build.VERSION.SDK_INT < 26) return;
        getWindow().setNavigationBarColor(bottom);
        getWindow().getDecorView().setSystemUiVisibility(light ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
      });
    }
    @JavascriptInterface public void print() {
      runOnUiThread(() -> getSystemService(PrintManager.class).print("NRS", web.createPrintDocumentAdapter("NRS"), new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()));
    }
  }

  private void outside(Uri u) {
    String scheme = String.valueOf(u.getScheme());
    if (!scheme.matches("https?|tel|mailto")) return;
    try { startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { Toast.makeText(this, "Açmaq üçün proqram yoxdur", Toast.LENGTH_SHORT).show(); }
  }

  private final Runnable again = () -> { if (failed && Listener.appOpen) web.reload(); };
  /** Without a connection the app tries by itself too (the moment after an update there often is none). */
  private void retry() { offline.removeCallbacks(again); offline.postDelayed(again, 3000); }

  private View offlineView() {
    LinearLayout l = new LinearLayout(this);
    l.setOrientation(LinearLayout.VERTICAL);
    l.setGravity(Gravity.CENTER);
    l.setBackgroundColor(getColor(R.color.back));
    TextView t = new TextView(this);
    t.setText("Proqrama qoşulmaq olmur.\nİnterneti yoxlayın.");
    t.setTextSize(18); t.setGravity(Gravity.CENTER); t.setPadding(40, 0, 40, 40);
    Button b = new Button(this);
    b.setText("Yenidən yoxla");
    b.setOnClickListener((v) -> web.reload());
    l.addView(t); l.addView(b, new LinearLayout.LayoutParams(-2, -2));
    l.setVisibility(View.GONE);
    return l;
  }

  private class Pages extends WebViewClient {
    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
      Uri u = r.getUrl(), home = Uri.parse(site);
      if (home.getScheme().equals(u.getScheme()) && home.getAuthority().equals(u.getAuthority())) return false;
      outside(u);
      return true;
    }
    @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap i) { failed = false; }
    @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
      if (!r.isForMainFrame()) return;
      failed = true;
      offline.setVisibility(View.VISIBLE);
      retry();
    }
    @Override public void onPageFinished(WebView v, String url) { if (!failed) offline.setVisibility(View.GONE); }
  }

  private class Asking extends WebChromeClient {
    @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
      if (picking != null) picking.onReceiveValue(null);
      picking = done;
      try { startActivityForResult(p.createIntent(), FILE); } catch (ActivityNotFoundException e) { picking = null; done.onReceiveValue(null); }
      return true;
    }
  }
}
