package uk.dimirror.nrs;

import android.content.*;

/** After the phone restarts (or the app is updated) it goes on listening without being opened. */
public class Boot extends BroadcastReceiver {
  @Override public void onReceive(Context c, Intent i) { Listener.start(c); }
}
