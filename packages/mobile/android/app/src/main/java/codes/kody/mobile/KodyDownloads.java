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

/** A web view ignores downloads. Hands Kody's own files to the phone's downloader. */
final class KodyDownloads {

    private KodyDownloads() {}

    static void handle(Bridge bridge) {
        Context context = bridge.getContext();
        String origin = KodyShellPlugin.origin(bridge);
        bridge
            .getWebView()
            .setDownloadListener((url, userAgent, disposition, type, length) -> {
                // Only Kody may use Kody's session, and only its files need it.
                if (!url.startsWith(origin + "/")) return;
                String name = URLUtil.guessFileName(url, disposition, type);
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
