package codes.kody.mobile;

import android.app.DownloadManager;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;
import com.getcapacitor.Bridge;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** A web view ignores downloads. Hands Kody's own files to the phone's downloader. */
final class KodyDownloads {

    private static final Pattern NAME = Pattern.compile("filename\\*=UTF-8''([^;]+)", Pattern.CASE_INSENSITIVE);

    private KodyDownloads() {}

    /** URLUtil doesn't read filename*, which is how Kody names files in any language. */
    private static String fileName(String url, String disposition, String type) {
        Matcher match = NAME.matcher(disposition == null ? "" : disposition);
        if (!match.find()) return URLUtil.guessFileName(url, disposition, type);
        return Uri.decode(match.group(1)).replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
    }

    static void handle(Bridge bridge) {
        Context context = bridge.getContext();
        String origin = KodyShellPlugin.origin(bridge);
        bridge
            .getWebView()
            .setDownloadListener((url, userAgent, disposition, type, length) -> {
                // Only Kody may use Kody's session, and only its files need it.
                if (!url.startsWith(origin + "/")) return;
                String name = fileName(url, disposition, type);
                DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url))
                    .addRequestHeader("User-Agent", userAgent)
                    .setMimeType(type)
                    .setTitle(name)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) request.addRequestHeader("Cookie", cookies);
                // The shared folder needs a storage permission before Android 10.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) request.setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    name
                );
                else request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name);
                context.getSystemService(DownloadManager.class).enqueue(request);
                Toast.makeText(context, context.getString(R.string.downloading, name), Toast.LENGTH_SHORT).show();
            });
    }
}
