package app.artha.android;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * The privacy rationale Health Connect links to ("Read privacy policy" in Health Connect's
 * permission screens). Health Connect only lets an app ask for health permissions when it declares
 * this screen: AndroidManifest's activity-alias for android.intent.action.VIEW_PERMISSION_USAGE +
 * android.intent.category.HEALTH_PERMISSIONS, guarded by android.permission.START_VIEW_PERMISSION_USAGE
 * (only the system can open it). Plain native text; no WebView, no network.
 */
public class HealthPrivacyActivity extends Activity {
  private static final int SURFACE = 0xFFF6F5F1;
  private static final int BRAND = 0xFF0E5A4A;
  private static final int INK = 0xFF1B2A26;
  private static final int MUTED = 0xFF5F6B67;
  private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
  private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    ScrollView scroll = new ScrollView(this);
    scroll.setBackgroundColor(SURFACE);
    scroll.setFillViewport(true);

    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(dp(24), dp(28), dp(24), dp(28));
    scroll.addView(box, new ViewGroup.LayoutParams(MATCH, WRAP));

    ImageView badge = new ImageView(this);
    badge.setImageResource(R.drawable.ic_artha_badge);
    badge.setContentDescription(getString(R.string.app_name));
    box.addView(badge, new LinearLayout.LayoutParams(dp(56), dp(56)));

    TextView title = text(getString(R.string.health_privacy_title), 22, INK, true);
    LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(MATCH, WRAP);
    titleLp.topMargin = dp(16);
    box.addView(title, titleLp);

    int[] paragraphs = {
      R.string.health_privacy_read, R.string.health_privacy_where, R.string.health_privacy_never,
      R.string.health_privacy_reminders, R.string.health_privacy_control, R.string.health_privacy_medical,
    };
    for (int p : paragraphs) {
      TextView t = text(getString(p), 16, p == R.string.health_privacy_medical ? MUTED : INK, false);
      t.setLineSpacing(0, 1.2f);
      LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(MATCH, WRAP);
      lp.topMargin = dp(14);
      box.addView(t, lp);
    }

    Button done = new Button(this);
    done.setText(R.string.health_privacy_done);
    done.setAllCaps(false);
    done.setTextColor(0xFFFFFFFF);
    done.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
    done.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    GradientDrawable pill = new GradientDrawable();
    pill.setColor(BRAND);
    pill.setCornerRadius(dp(24));
    done.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), pill, null));
    done.setStateListAnimator(null);
    done.setPadding(dp(28), dp(12), dp(28), dp(12));
    done.setOnClickListener(v -> finish());
    LinearLayout.LayoutParams doneLp = new LinearLayout.LayoutParams(WRAP, WRAP);
    doneLp.topMargin = dp(28);
    doneLp.gravity = Gravity.START;
    box.addView(done, doneLp);

    setContentView(scroll);
    applyInsets(scroll);
  }

  @SuppressWarnings("deprecation") // getSystemWindowInset* below API 30
  private static void applyInsets(View v) {
    v.setOnApplyWindowInsetsListener((view, insets) -> {
      if (Build.VERSION.SDK_INT >= 30) {
        Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        view.setPadding(i.left, i.top, i.right, i.bottom);
        return WindowInsets.CONSUMED;
      }
      view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
          insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
      return insets.consumeSystemWindowInsets();
    });
    v.requestApplyInsets();
  }

  private TextView text(String s, int sp, int color, boolean bold) {
    TextView t = new TextView(this);
    t.setText(s);
    t.setTextColor(color);
    t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
    if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    return t;
  }

  private int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }
}
