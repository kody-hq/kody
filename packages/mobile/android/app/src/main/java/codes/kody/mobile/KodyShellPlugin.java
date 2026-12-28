package codes.kody.mobile;

import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.HapticFeedbackConstants;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;

/**
 * The small native pieces of {@code window.kodyMobile} that no Capacitor plugin
 * covers. {@code www/kody-mobile.js} is the only caller.
 */
@CapacitorPlugin(name = "KodyShell")
public class KodyShellPlugin extends Plugin {

    /** Kody's own address, such as https://kody.codes. */
    static String origin(Bridge bridge) {
        Uri url = Uri.parse(bridge.getServerUrl());
        return url.getScheme() + "://" + url.getEncodedAuthority();
    }

    static String startUrl(Bridge bridge) {
        return origin(bridge) + bridge.getConfig().getStartPath();
    }

    /** {@code www/kody-mobile.js}, told which app it runs in. */
    static void addBridgeScript(Bridge bridge) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        String origin = origin(bridge);
        JSObject app = new JSObject();
        app.put("id", bridge.getContext().getPackageName());
        app.put("origin", origin);
        app.put("platform", "android");
        app.put("push", hasFirebase(bridge.getContext()));
        app.put("pushEnvironment", "production");
        app.put("device", Build.MODEL);
        try {
            String source = readAsset(bridge.getContext(), "public/kody-mobile.js");
            WebViewCompat.addDocumentStartJavaScript(
                bridge.getWebView(),
                source.replace("const app = __KODY_APP__", "const app = " + app),
                Set.of(origin)
            );
        } catch (IOException error) {
            throw new IllegalStateException("The app was built without www/kody-mobile.js", error);
        }
    }

    /**
     * Builds without google-services.json have no Firebase, and asking it for a
     * push token would crash the app. The page hides notifications instead.
     */
    @SuppressLint("DiscouragedApi")
    private static boolean hasFirebase(Context context) {
        return context.getResources().getIdentifier("google_app_id", "string", context.getPackageName()) != 0;
    }

    private static String readAsset(Context context, String path) throws IOException {
        try (InputStream input = context.getAssets().open(path)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int read; (read = input.read(buffer)) != -1; ) output.write(buffer, 0, read);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    /** The ids are what packages/worker/src/push/app-push.ts sends to. */
    static void createChannels(Context context) {
        NotificationChannel chat = new NotificationChannel(
            "chat",
            context.getString(R.string.channel_chat),
            NotificationManager.IMPORTANCE_HIGH
        );
        NotificationChannel account = new NotificationChannel(
            "account",
            context.getString(R.string.channel_account),
            NotificationManager.IMPORTANCE_DEFAULT
        );
        context.getSystemService(NotificationManager.class).createNotificationChannels(List.of(chat, account));
    }

    /** Open a fresh browser visit without passing a web view session to the browser. */
    @PluginMethod
    public void openAppInBrowser(PluginCall call) {
        String path = call.getString("path");
        if (path == null || !path.matches("/@[a-z0-9-]+/packages/[a-z0-9]+(?:-[a-z0-9]+)*(?:%40(?=[a-z0-9-]{1,32}/)[a-z0-9]+(?:-[a-z0-9]+)*)?/open")) {
            call.reject("Invalid app address.");
            return;
        }
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(origin(getBridge()) + path));
        browser.addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            getActivity().startActivity(browser);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("Couldn't open the browser.", error);
        }
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
        settings.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        getActivity().startActivity(settings);
        call.resolve();
    }

    /** Android launchers count the notifications still showing; there is no number to set. */
    @PluginMethod
    public void setBadge(PluginCall call) {
        if (call.getInt("count", 0) == 0) getContext().getSystemService(NotificationManager.class).cancelAll();
        call.resolve();
    }

    /** There is no Android widget yet, so nothing outside the page to update. */
    @PluginMethod
    public void setAccount(PluginCall call) {
        call.resolve();
    }

    /** The offline page's "Try again". */
    @PluginMethod
    public void retry(PluginCall call) {
        getBridge().executeOnMainThread(() -> getBridge().getWebView().loadUrl(startUrl(getBridge())));
        call.resolve();
    }

    @PluginMethod
    public void tap(PluginCall call) {
        getBridge().executeOnMainThread(() ->
            getBridge().getWebView().performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
        );
        call.resolve();
    }
}
