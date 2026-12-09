package com.njikotrade.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String DEFAULT_APP_URL = "https://njikotrade.com";
    private static final String OFFLINE_BASE_URL = "https://offline.njikotrade.local/";
    private static final String OFFLINE_HISTORY_URL = "https://offline.njikotrade.local/offline.html";
    private static final String FALLBACK_OFFLINE_HTML =
            "<!doctype html><html><head><meta charset=\"utf-8\">"
                    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                    + "<title>Offline — NjikoTrade</title>"
                    + "<style>body{margin:0;background:#05070A;color:#F3F6FA;font-family:sans-serif;"
                    + "display:flex;align-items:center;justify-content:center;min-height:100vh;"
                    + "text-align:center;padding:24px;box-sizing:border-box}"
                    + "button{margin-top:16px;padding:12px 24px;border:0;border-radius:10px;"
                    + "background:#00FF88;color:#05070A;font-weight:700;font-size:15px}</style></head>"
                    + "<body><div><h1>You're offline</h1>"
                    + "<p>Check your internet connection and try again.</p>"
                    + "<button onclick=\"window.NjikoOffline&&window.NjikoOffline.retry()\">Try Again</button>"
                    + "</div></body></html>";
    private static final long MANUAL_RETRY_COOLDOWN_MS = 1500L;
    private static final long AUTO_RELOAD_COOLDOWN_MS = 4000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    private boolean showingOffline = false;
    private boolean offlineLoadPending = false;
    private boolean mainFrameFailed = false;
    private boolean manualRetryInFlight = false;
    private boolean lastAttemptFailed = false;
    private String lastFailedUrl = null;
    private String cachedOfflineHtml = null;
    private long lastManualRetryMs = 0L;
    private long lastAutoReloadMs = 0L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        Bridge activeBridge = getBridge();
        if (activeBridge != null && activeBridge.getWebView() != null) {
            WebView webView = activeBridge.getWebView();
            webView.addJavascriptInterface(new OfflineJsBridge(), "NjikoOffline");
            activeBridge.setWebViewClient(new OfflineAwareWebViewClient(activeBridge));

            if (!hasUsableNetwork()) {
                showingOffline = true;
                mainFrameFailed = true;
                lastFailedUrl = resolveTargetUrl(activeBridge);
                scheduleOfflineScreen(webView);
            }
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        registerNetworkCallbackIfNeeded();
        if (showingOffline && hasValidatedInternet()) {
            attemptAutoReload();
        }
    }

    @Override
    public void onStop() {
        unregisterNetworkCallback();
        super.onStop();
    }

    @Override
    public void onDestroy() {
        unregisterNetworkCallback();
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private void registerNetworkCallbackIfNeeded() {
        if (connectivityManager == null || networkCallback != null) {
            return;
        }
        ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                if (hasValidatedInternet()) {
                    mainHandler.post(() -> attemptAutoReload());
                }
            }

            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                if (caps != null
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                    mainHandler.post(() -> attemptAutoReload());
                }
            }
        };
        try {
            NetworkRequest request = new NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build();
            connectivityManager.registerNetworkCallback(request, callback);
            networkCallback = callback;
        } catch (RuntimeException ignored) {
            networkCallback = null;
        }
    }

    private void unregisterNetworkCallback() {
        if (connectivityManager == null || networkCallback == null) {
            return;
        }
        try {
            connectivityManager.unregisterNetworkCallback(networkCallback);
        } catch (RuntimeException ignored) {
            // Already unregistered, lacks permission, or system service unavailable.
        } finally {
            networkCallback = null;
        }
    }

    private boolean hasUsableNetwork() {
        if (connectivityManager == null) {
            return false;
        }
        try {
            Network active = connectivityManager.getActiveNetwork();
            if (active == null) {
                return false;
            }
            NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(active);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private boolean hasValidatedInternet() {
        if (connectivityManager == null) {
            return false;
        }
        try {
            Network active = connectivityManager.getActiveNetwork();
            if (active == null) {
                return false;
            }
            NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(active);
            return caps != null
                    && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private void attemptAutoReload() {
        if (isFinishing() || isDestroyed() || !showingOffline) {
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - lastAutoReloadMs < AUTO_RELOAD_COOLDOWN_MS) {
            return;
        }
        lastAutoReloadMs = now;
        reloadTargetUrl();
    }

    private void reloadTargetUrl() {
        Bridge activeBridge = getBridge();
        if (activeBridge == null || activeBridge.getWebView() == null) {
            return;
        }
        showingOffline = false;
        offlineLoadPending = false;
        mainFrameFailed = false;
        lastAttemptFailed = false;
        updateOfflineBanner("Connection restored — loading…", true);
        activeBridge.getWebView().loadUrl(resolveTargetUrl(activeBridge));
    }

    private void scheduleOfflineScreen(WebView view) {
        if (view == null || offlineLoadPending) {
            return;
        }
        offlineLoadPending = true;
        view.post(() -> {
            offlineLoadPending = false;
            if (isFinishing() || isDestroyed() || !showingOffline) {
                return;
            }
            view.stopLoading();
            view.loadDataWithBaseURL(
                    OFFLINE_BASE_URL,
                    readOfflineHtml(),
                    "text/html",
                    "UTF-8",
                    OFFLINE_HISTORY_URL);
        });
    }

    private String readOfflineHtml() {
        if (cachedOfflineHtml != null) {
            return cachedOfflineHtml;
        }
        try (InputStream inputStream = getAssets().open("offline.html");
             ByteArrayOutputStream outputStream = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int bytesRead;
            while ((bytesRead = inputStream.read(buffer)) != -1) {
                outputStream.write(buffer, 0, bytesRead);
            }
            cachedOfflineHtml = new String(outputStream.toByteArray(), StandardCharsets.UTF_8);
            return cachedOfflineHtml;
        } catch (IOException ignored) {
            return FALLBACK_OFFLINE_HTML;
        }
    }

    private static boolean isOfflineUrl(String url) {
        return url != null && url.startsWith(OFFLINE_BASE_URL);
    }

    private String resolveTargetUrl(Bridge activeBridge) {
        String configured = activeBridge != null ? activeBridge.getServerUrl() : null;
        String baseUrl = (configured != null && !configured.trim().isEmpty()) ? configured : DEFAULT_APP_URL;

        if (lastFailedUrl != null) {
            try {
                Uri failedUri = Uri.parse(lastFailedUrl);
                Uri baseUri = Uri.parse(baseUrl);
                if (failedUri.getHost() != null
                        && baseUri.getHost() != null
                        && failedUri.getHost().equalsIgnoreCase(baseUri.getHost())) {
                    return lastFailedUrl;
                }
            } catch (RuntimeException ignored) {
                // Fall back to base server URL.
            }
        }
        return baseUrl;
    }

    private void updateOfflineBanner(String message, boolean connecting) {
        Bridge activeBridge = getBridge();
        if (activeBridge == null || activeBridge.getWebView() == null) {
            return;
        }
        String current = activeBridge.getWebView().getUrl();
        if (!isOfflineUrl(current)) {
            return;
        }
        String js = "window.__njikoSetOfflineStatus && window.__njikoSetOfflineStatus("
                + JSONObject.quote(message)
                + ", "
                + connecting
                + ");";
        activeBridge.getWebView().evaluateJavascript(js, null);
    }

    private static boolean isNetworkErrorCode(int errorCode) {
        return errorCode == WebViewClient.ERROR_HOST_LOOKUP
                || errorCode == WebViewClient.ERROR_CONNECT
                || errorCode == WebViewClient.ERROR_TIMEOUT
                || errorCode == WebViewClient.ERROR_IO
                || errorCode == WebViewClient.ERROR_UNKNOWN;
    }

    private final class OfflineJsBridge {
        @JavascriptInterface
        public void retry() {
            mainHandler.post(() -> {
                if (isFinishing() || isDestroyed() || !showingOffline) {
                    return;
                }
                long now = SystemClock.elapsedRealtime();
                if (now - lastManualRetryMs < MANUAL_RETRY_COOLDOWN_MS) {
                    return;
                }
                lastManualRetryMs = now;

                if (!hasUsableNetwork()) {
                    updateOfflineBanner("Still offline", false);
                    return;
                }
                manualRetryInFlight = true;
                reloadTargetUrl();
            });
        }
    }

    private final class OfflineAwareWebViewClient extends BridgeWebViewClient {

        OfflineAwareWebViewClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            super.onPageStarted(view, url, favicon);
            if (isOfflineUrl(url)) {
                showingOffline = true;
            } else if (url != null && (url.startsWith("https://") || url.startsWith("http://"))) {
                mainFrameFailed = false;
                lastFailedUrl = url;
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            super.onReceivedError(view, request, error);

            if (request == null || !request.isForMainFrame() || error == null) {
                return;
            }
            Uri reqUri = request.getUrl();
            if (reqUri == null) {
                return;
            }
            String scheme = reqUri.getScheme();
            String urlString = reqUri.toString();
            if (isOfflineUrl(urlString)
                    || (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme))) {
                return;
            }
            if (!isNetworkErrorCode(error.getErrorCode())) {
                return;
            }

            mainFrameFailed = true;
            if (manualRetryInFlight) {
                lastAttemptFailed = true;
                manualRetryInFlight = false;
            }
            showingOffline = true;
            lastFailedUrl = urlString;
            scheduleOfflineScreen(view);
        }

        @Override
        public void onReceivedHttpError(
                WebView view,
                WebResourceRequest request,
                WebResourceResponse errorResponse) {
            // Preserve HTTP 4xx/5xx responses untouched — never show the offline screen for server HTTP errors.
            super.onReceivedHttpError(view, request, errorResponse);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (isOfflineUrl(url)) {
                if (lastAttemptFailed) {
                    updateOfflineBanner("Still unable to reach NjikoTrade", false);
                    lastAttemptFailed = false;
                }
            } else if (url != null
                    && (url.startsWith("https://") || url.startsWith("http://"))
                    && !mainFrameFailed) {
                showingOffline = false;
                manualRetryInFlight = false;
                lastAttemptFailed = false;
            }
        }
    }
}
