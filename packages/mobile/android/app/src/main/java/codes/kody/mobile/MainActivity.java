package codes.kody.mobile;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** A slow network still ends in a page or the offline screen. */
    private static final long SPLASH_LIMIT_MS = 10_000;

    private boolean painted = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        long started = SystemClock.uptimeMillis();
        splash.setKeepOnScreenCondition(() -> !painted && SystemClock.uptimeMillis() - started < SPLASH_LIMIT_MS);
        registerPlugin(KodyAuthPlugin.class);
        registerPlugin(KodyShellPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        KodyShellPlugin.createChannels(this);
    }

    @Override
    protected void load() {
        super.load();
        // After Capacitor's own script, which kody-mobile.js calls into.
        KodyShellPlugin.addBridgeScript(bridge);
        KodyDownloads.handle(bridge);
        bridge.setWebViewClient(
            new BridgeWebViewClient(bridge) {
                /** Keep app redirects in the frame. Never send a subframe to an Android intent. */
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    if (request.isForMainFrame()) return super.shouldOverrideUrlLoading(view, request);
                    String scheme = request.getUrl().getScheme();
                    return !"https".equals(scheme) && !"http".equals(scheme) && !"about".equals(scheme);
                }

                /** Kody's own 404 and error pages say more than "offline" would. */
                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {}
            }
        );
        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    painted = true;
                }

                /** Android can reclaim the page's memory. Without this the app dies with it. */
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    recreate();
                    return true;
                }
            }
        );
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    goBack();
                }
            }
        );
    }

    /** Back closes what is open on the page, then goes back a page, then leaves. */
    private void goBack() {
        WebView view = bridge.getWebView();
        view.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('kody:back', { cancelable: true }))",
            (unhandled) -> {
                if ("false".equals(unhandled)) return;
                // Chats is home, whatever history sign-in or a restart left behind.
                boolean home = KodyShellPlugin.startUrl(bridge).equals(view.getUrl());
                if (view.canGoBack() && !home) view.goBack();
                else moveTaskToBack(true);
            }
        );
    }
}
