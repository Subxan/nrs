package uk.dimirror.nrs;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.*;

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
    s.setUserAgentString(s.getUserAgentString() + " NRSApp/1");
    CookieManager.getInstance().setAcceptCookie(true);
    web.setWebViewClient(new Pages());
    web.setWebChromeClient(new Asking());
    web.setDownloadListener((url, ua, disposition, mime, size) -> outside(Uri.parse(url)));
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

  @Override protected void onResume() { super.onResume(); web.onResume(); Listener.appOpen = true; Listener.start(this); }
  @Override protected void onPause() { super.onPause(); web.onPause(); Listener.appOpen = false; CookieManager.getInstance().flush(); Listener.start(this); } // may have just signed in
  @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); web.saveState(b); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
  @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else moveTaskToBack(true); }

  @Override protected void onActivityResult(int code, int result, Intent data) {
    if (code == FILE && picking != null) { picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data)); picking = null; }
  }

  private void outside(Uri u) {
    String scheme = String.valueOf(u.getScheme());
    if (!scheme.matches("https?|tel|mailto")) return;
    try { startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { Toast.makeText(this, "Açmaq üçün proqram yoxdur", Toast.LENGTH_SHORT).show(); }
  }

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
    @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) { failed = true; offline.setVisibility(View.VISIBLE); } }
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
