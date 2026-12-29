package codes.kody.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.webkit.CookieManager;
import androidx.activity.result.ActivityResultLauncher;
import androidx.browser.auth.AuthTabIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpCookie;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Signs the web view in through the phone's browser, the Android twin of
 * KodyAuthPlugin.swift and packages/desktop/browser-login.cjs. The website
 * approves at /desktop/login and redirects to <app ID>://auth/callback.
 *
 * Browsers with Auth Tab hand that callback straight back. Older ones open it
 * as a link, which another app could also claim; the verifier never leaves this
 * app, so the code alone is useless. The session cookie goes into the web
 * view's cookie store, never to JavaScript.
 */
@CapacitorPlugin(name = "KodyAuth")
public class KodyAuthPlugin extends Plugin {

    private static final String CANCELED = "Sign-in was canceled.";
    private static final String FAILED = "Could not complete sign-in. Please try again.";
    private static final long ATTEMPT_LIMIT_MS = 10 * 60 * 1000;

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private ActivityResultLauncher<Intent> browser;
    private PluginCall pending;

    @Override
    public void load() {
        browser = getBridge().registerForActivityResult(new AuthTabIntent.AuthenticateUserResultContract(), (result) -> {
            if (result.resultCode == AuthTabIntent.RESULT_OK && result.resultUri != null) finish(result.resultUri);
            // A browser without Auth Tab reports closing right around when it
            // opens the callback link. Give the link a moment to win.
            else main.postDelayed(() -> {
                if (attempt().contains("state")) fail(CANCELED);
            }, 700);
        });
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        if (call.getBoolean("adding", false)) {
            call.reject("Adding an account isn't supported in the app yet.");
            return;
        }
        main.post(() -> {
            if (pending != null) pending.reject(CANCELED);
            pending = call;
            try {
                start("signup".equals(call.getString("mode")) ? "signup" : "login");
            } catch (GeneralSecurityException | RuntimeException error) {
                Logger.error(getLogTag(), "Could not open sign-in", error);
                fail("Could not open sign-in.");
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        main.post(() -> {
            fail(CANCELED);
            call.resolve();
        });
    }

    private void start(String mode) throws GeneralSecurityException {
        String verifier = randomToken();
        String state = randomToken();
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
        // Kept on disk because Android may stop the app while the browser is up.
        attempt().edit().putString("state", state).putString("verifier", verifier).putLong("at", System.currentTimeMillis()).commit();
        Uri url = Uri.parse(KodyShellPlugin.origin(getBridge()) + "/desktop/login")
            .buildUpon()
            .appendQueryParameter("callback", callback())
            .appendQueryParameter("challenge", base64Url(digest))
            .appendQueryParameter("state", state)
            .appendQueryParameter("mode", mode)
            .build();
        new AuthTabIntent.Builder().build().launch(browser, url, getContext().getPackageName());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        Uri url = intent.getData();
        if (url != null && url.toString().startsWith(callback() + "?")) finish(url);
    }

    private void finish(Uri url) {
        SharedPreferences attempt = attempt();
        String state = attempt.getString("state", null);
        String verifier = attempt.getString("verifier", null);
        boolean expired = System.currentTimeMillis() - attempt.getLong("at", 0) > ATTEMPT_LIMIT_MS;
        // Not our attempt: another app can open this link too. Leave ours alone.
        if (state == null || !state.equals(url.getQueryParameter("state"))) return;
        attempt.edit().clear().commit();
        String code = url.getQueryParameter("code");
        if ("access_denied".equals(url.getQueryParameter("error"))) fail(CANCELED);
        else if (expired || code == null || !code.matches("[A-Za-z0-9_-]{43}")) fail(FAILED);
        else network.execute(() -> {
            try {
                String cookie = exchange(KodyShellPlugin.origin(getBridge()), code, verifier);
                main.post(() -> signedIn(cookie));
            } catch (IOException | RuntimeException error) {
                Logger.error(getLogTag(), "Sign-in exchange failed", error);
                main.post(() -> fail(FAILED));
            }
        });
    }

    private void signedIn(String cookie) {
        CookieManager cookies = CookieManager.getInstance();
        String origin = KodyShellPlugin.origin(getBridge());
        cookies.setCookie(origin, cookie, (saved) -> {
            if (!saved) {
                fail(FAILED);
                return;
            }
            // The exchange runs outside the web view. Clear the previous visit's
            // renewal and recovery cookies before loading the new account.
            String header = cookies.getCookie(origin);
            if (header != null) {
                boolean secure = origin.startsWith("https:");
                for (String pair : header.split(";")) {
                    int separator = pair.indexOf('=');
                    if (separator < 0) continue;
                    String name = pair.substring(0, separator).trim();
                    if (isPreviousVisit(name, secure)) {
                        cookies.setCookie(origin, name + "=; Max-Age=0; Path=/; HttpOnly" + (secure ? "; Secure" : ""));
                    }
                }
            }
            cookies.flush();
            getBridge().getWebView().loadUrl(KodyShellPlugin.startUrl(getBridge()));
            if (pending != null) pending.resolve();
            pending = null;
        });
    }

    static boolean isPreviousVisit(String name, boolean secure) {
        String prefix = secure ? "__Host-kody_" : "kody_";
        return name.matches(prefix + "session_(renewal|retry_[1-9][0-9]*(_renewal)?)")
            || name.matches(prefix + "accounts_retry_[1-9][0-9]*");
    }

    private void fail(String message) {
        attempt().edit().clear().commit();
        if (pending != null) pending.reject(message);
        pending = null;
    }

    /**
     * POST /desktop/session, as packages/desktop/main.cjs does, with no shared
     * cookie jar and no redirects. Only the httpOnly, host-only session cookie
     * is accepted, mirroring readDesktopSessionCookie.
     */
    private static String exchange(String origin, String code, String verifier) throws IOException {
        JSObject body = new JSObject();
        body.put("code", code);
        body.put("verifier", verifier);
        body.put("adding", false);
        HttpURLConnection connection = (HttpURLConnection) new URL(origin + "/desktop/session").openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(20_000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            try (OutputStream output = connection.getOutputStream()) {
                output.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (connection.getResponseCode() != HttpURLConnection.HTTP_NO_CONTENT) throw new IOException(
                "Kody answered " + connection.getResponseCode()
            );
            boolean secure = origin.startsWith("https:");
            String name = secure ? "__Host-kody_session" : "kody_session";
            for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
                if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
                for (String value : header.getValue()) {
                    HttpCookie cookie = HttpCookie.parse(value).get(0);
                    if (
                        cookie.getName().equals(name) &&
                        cookie.isHttpOnly() &&
                        cookie.getDomain() == null &&
                        "/".equals(cookie.getPath()) &&
                        (!secure || cookie.getSecure())
                    ) return value;
                }
            }
            throw new IOException("Kody sent no session");
        } finally {
            connection.disconnect();
        }
    }

    /** Kody and Kody Beta each answer to their own app ID. */
    private String callback() {
        return getContext().getPackageName() + "://auth/callback";
    }

    private SharedPreferences attempt() {
        return getContext().getSharedPreferences("sign-in", Context.MODE_PRIVATE);
    }

    private static String randomToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return base64Url(bytes);
    }

    private static String base64Url(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }
}
