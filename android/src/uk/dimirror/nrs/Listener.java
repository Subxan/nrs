package uk.dimirror.nrs;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.*;
import android.os.*;
import android.webkit.CookieManager;
import java.io.*;
import java.net.*;
import java.util.*;
import org.json.*;

/**
 * Asks the program every half minute what this person should know (GET /api/alerts/mine: new orders at the desk, rooms to
 * clean, an order taken in) and shows it with a sound, also while the app is closed. Signed in with the page's own cookie.
 */
public class Listener extends Service {
  static final String NEWS = "news", ON = "on";
  static final int EVERY = 30000, SIGNED_OUT = 300000;
  static volatile boolean appOpen = false;
  private volatile boolean running;
  private Thread thread;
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
      NotificationChannel news = new NotificationChannel(NEWS, "Sifariş və təmizlik", NotificationManager.IMPORTANCE_HIGH);
      news.enableVibration(true);
      news.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
        new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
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
    if (thread != null) thread.interrupt(); // opened or just signed in: ask now
    return START_STICKY;
  }

  @Override public void onDestroy() { running = false; if (thread != null) thread.interrupt(); if (awake.isHeld()) awake.release(); }

  private void loop() {
    while (running) {
      int wait = EVERY;
      try { if (!ask()) wait = appOpen ? EVERY / 2 : SIGNED_OUT; } catch (Exception e) { /* no connection: again next time */ }
      // Held over the wait too: a sleeping phone would otherwise stop asking. Not when nobody is signed in.
      if (wait == EVERY) awake.acquire(EVERY * 3L); else if (awake.isHeld()) awake.release();
      try { Thread.sleep(wait); } catch (InterruptedException e) { /* ask now */ }
    }
  }

  private Notification.Builder builder(String channel) {
    Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel)
      : new Notification.Builder(this).setPriority(channel.equals(NEWS) ? Notification.PRIORITY_HIGH : Notification.PRIORITY_MIN)
        .setDefaults(channel.equals(NEWS) ? Notification.DEFAULT_ALL : 0);
    return b.setSmallIcon(R.drawable.bell).setColor(0xFF2463EB);
  }

  private PendingIntent open(String url, int id) {
    Intent i = new Intent(this, MainActivity.class).setAction("open" + id).putExtra("url", url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    return PendingIntent.getActivity(this, id, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  /** False: nobody is signed in on this phone. */
  private boolean ask() throws Exception {
    String site = getString(R.string.site);
    String cookie = CookieManager.getInstance().getCookie(site);
    if (cookie == null || cookie.isEmpty()) return false;
    HttpURLConnection c = (HttpURLConnection) new URL(site + "/api/alerts/mine").openConnection();
    JSONArray list;
    try {
      c.setConnectTimeout(10000); c.setReadTimeout(20000); c.setInstanceFollowRedirects(false); c.setUseCaches(false);
      c.setRequestProperty("Cookie", cookie);
      int code = c.getResponseCode();
      if (code == 401) return false;
      if (code != 200) return true;
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] part = new byte[8192];
      try (InputStream in = c.getInputStream()) { for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n); }
      list = new JSONArray(out.toString("UTF-8"));
    } finally { c.disconnect(); }
    show(list);
    return true;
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
