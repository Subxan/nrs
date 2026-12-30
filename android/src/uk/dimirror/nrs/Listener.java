package uk.dimirror.nrs;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.net.Uri;
import android.os.*;
import android.webkit.CookieManager;
import java.io.*;
import java.net.*;
import java.util.*;
import org.json.*;

/**
 * Asks the program what this person should know (GET /api/alerts/mine: new orders at the desk, rooms to clean, an order
 * taken in) and shows it with a sound, also while the app is closed. Between two askings it waits on GET /api/changes, which
 * answers the moment anybody saves something. Signed in with the page's own cookie.
 */
public class Listener extends Service {
  // A channel keeps the sound it was made with for good: another sound needs another name (and the old one taken away).
  static final String NEWS = "news3", ON = "on";
  private static final long[] SHAKE = { 0, 400, 150, 400, 150, 800 };
  static final int EVERY = 30000, SIGNED_OUT = 300000;
  static volatile boolean appOpen = false;
  private volatile boolean running;
  private Thread thread;
  private volatile HttpURLConnection waiting;
  private String since = "";
  private PowerManager.WakeLock awake;

  static void start(Context c) {
    try {
      Intent i = new Intent(c, Listener.class);
      if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    } catch (RuntimeException e) { /* not allowed from the background now: started when the app is opened */ }
  }

  @Override public IBinder onBind(Intent i) { return null; }

  @Override public void onCreate() {
    NotificationManager m = getSystemService(NotificationManager.class);
    if (Build.VERSION.SDK_INT >= 26) {
      m.deleteNotificationChannel("news");
      NotificationChannel news = new NotificationChannel(NEWS, "Sifariş və təmizlik", NotificationManager.IMPORTANCE_HIGH);
      news.setVibrationPattern(SHAKE);
      news.setSound(chime(), LOUD);
      m.createNotificationChannel(news);
      NotificationChannel on = new NotificationChannel(ON, "Proqram işləyir", NotificationManager.IMPORTANCE_MIN);
      on.setShowBadge(false);
      m.createNotificationChannel(on);
    }
    Notification n = builder(ON).setContentTitle("Bildirişlər açıqdır").setContentIntent(open("", 0)).setOngoing(true).build();
    if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(1, n);
    awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nrs:ask");
    awake.setReferenceCounted(false);
    running = true;
    thread = new Thread(this::loop, "ask");
    thread.start();
  }

  @Override public int onStartCommand(Intent i, int flags, int id) {
    wake(); // opened or just signed in: ask now
    return START_STICKY;
  }

  /** Ends the wait. Closing a connection is network work, which the main thread may not do. */
  private void wake() {
    HttpURLConnection c = waiting;
    if (c != null) new Thread(c::disconnect).start(); else if (thread != null) thread.interrupt();
  }

  @Override public void onDestroy() { running = false; wake(); if (thread != null) thread.interrupt(); if (awake.isHeld()) awake.release(); }

  private void loop() {
    while (running) {
      int wait = EVERY;
      // Held over the wait too: a sleeping phone would otherwise stop asking. Not when nobody is signed in.
      awake.acquire(EVERY * 3L);
      long from = SystemClock.elapsedRealtime();
      try {
        // The version first, then the news: what is saved in between ends the wait at once.
        if (since.isEmpty()) since = version(5000);
        if (!ask()) wait = appOpen ? EVERY / 2 : SIGNED_OUT;
        else if (!since.isEmpty()) { since = version(40000); wait = 0; }
      } catch (Exception e) {
        // Woken, or no connection. Never faster than this, however the connection fails.
        since = "";
        wait = SystemClock.elapsedRealtime() - from < 3000 ? 5000 : 1000;
      }
      if (wait > EVERY && awake.isHeld()) awake.release();
      if (wait > 0) try { Thread.sleep(wait); } catch (InterruptedException e) { /* ask now */ }
    }
  }

  /** The app's own sound, at the volume of a call; newer Androids play it at that of notifications all the same (MainActivity.askVolume).
   * A silenced phone stays silent. */
  private static final AudioAttributes LOUD = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
  /** By name: the number of a resource may change with an update, the channel would still ask for the old one. */
  private Uri chime() { return Uri.parse("android.resource://" + getPackageName() + "/raw/chime"); }

  private Notification.Builder builder(String channel) {
    Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel)
      : new Notification.Builder(this).setPriority(channel.equals(NEWS) ? Notification.PRIORITY_HIGH : Notification.PRIORITY_MIN)
        .setDefaults(channel.equals(NEWS) ? Notification.DEFAULT_LIGHTS : 0);
    if (Build.VERSION.SDK_INT < 26 && channel.equals(NEWS)) b.setSound(chime(), LOUD).setVibrate(SHAKE);
    return b.setSmallIcon(R.drawable.bell).setColor(0xFF2463EB);
  }

  private PendingIntent open(String url, int id) {
    Intent i = new Intent(this, MainActivity.class).setAction("open" + id).putExtra("url", url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    return PendingIntent.getActivity(this, id, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  /** The version of the program's data, once it is newer than the one known (or the server is tired of waiting). "": signed out. */
  private String version(int limit) throws Exception {
    String s = fetch("/api/changes?since=" + since, limit);
    return s == null ? "" : new JSONObject(s).getString("v");
  }

  /** False: nobody is signed in on this phone. */
  private boolean ask() throws Exception {
    String s = fetch("/api/alerts/mine", 20000);
    if (s == null) return false;
    show(new JSONArray(s));
    return true;
  }

  /** An answer as text; null: nobody is signed in. */
  private String fetch(String path, int limit) throws Exception {
    String site = getString(R.string.site);
    String cookie = CookieManager.getInstance().getCookie(site);
    if (cookie == null || cookie.isEmpty()) return null;
    HttpURLConnection c = (HttpURLConnection) new URL(site + path).openConnection();
    try {
      c.setConnectTimeout(10000); c.setReadTimeout(limit); c.setInstanceFollowRedirects(false); c.setUseCaches(false);
      c.setRequestProperty("Cookie", cookie);
      if (path.startsWith("/api/changes")) waiting = c;
      int code = c.getResponseCode();
      if (code == 401) return null;
      if (code != 200) throw new IOException("answer " + code);
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] part = new byte[8192];
      try (InputStream in = c.getInputStream()) { for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n); }
      return out.toString("UTF-8");
    } finally { waiting = null; c.disconnect(); }
  }

  private void show(JSONArray list) throws JSONException {
    NotificationManager m = getSystemService(NotificationManager.class);
    SharedPreferences store = getSharedPreferences("shown", MODE_PRIVATE);
    Set<String> before = store.getStringSet("keys", Collections.emptySet());
    Set<String> now = new HashSet<>();
    for (int i = 0; i < list.length(); i++) {
      JSONObject a = list.getJSONObject(i);
      String key = a.getString("key");
      now.add(key);
      // With the app in front the page itself shows these two.
      if (before.contains(key) || (appOpen && (key.startsWith("order|") || key.startsWith("ready|")))) continue;
      String text = a.optString("text");
      m.notify(key, 2, builder(NEWS).setContentTitle(a.getString("title")).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
        .setCategory(Notification.CATEGORY_MESSAGE).setAutoCancel(true).setContentIntent(open(a.optString("url"), key.hashCode())).build());
    }
    for (String key : before) if (!now.contains(key)) m.cancel(key, 2); // dealt with by somebody
    store.edit().putStringSet("keys", now).apply();
  }
}
