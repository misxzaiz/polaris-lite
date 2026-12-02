package com.polarislite.app;

import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Environment;
import android.view.Window;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

/**
 * polaris-lite Android 壳（Capacitor）。
 *
 * 连接模型（docs/mobile-plan.md §5/§10）：
 * - APK 内嵌 dist 是「壳资产」，lite 的会话/AI/工具全在**电脑服务端**；
 * - 首启由用户输入电脑地址，原生存 SharedPreferences(plite.server.url) 并把 WebView
 *   切到该地址——页面以电脑为源，同源 cookie/fetch 全部正确；
 * - 时序关键：Bridge 的构造（load()）内部会 loadWebView() 加载 https://localhost，
 *   此时才启动 localServer。**不得在 onCreate 抢跑 loadUrl**——那会打到尚未监听的
 *   localServer 上（ERR_CONNECTION_REFUSED）。切源在 onResume（bridge 就绪后）执行。
 * - 引导页 = 内嵌 index.html 的引导层（仅 https://localhost 源渲染），用户提交经
 *   plite://set-server?u=<addr> 由下方 WebViewClient 拦截回原生侧。
 *
 * 外链纪律（2026-11-23 外链/返回修复）：
 * - capacitor.config.json 的 server.allowNavigation 已白名单化（localhost/127.0.0.1）。
 *   但页面实际源是「用户输入的电脑地址」，Bridge.appUrl 固定是 https://localhost，
 *   launchIntent 的同源判定对不上；且 setServerBasePath 只换本地服务器目录、不更新
 *   appUrl，不能拿来切源。因此这里用**自判定 client**：以当前 serverUrl 为同源基准，
 *   同源(或 plite:/data:/blob:)交 WebView 正常加载，跨源 http/https 抛系统浏览器——
 *   语义与 Bridge.launchIntent 一致，只是同源基准改为动态 serverUrl。
 * - 资源拦截不能丢：shouldInterceptRequest 委托回 BridgeWebViewClient（本地服务器
 *   资产 + JS 注入 + CapacitorHttp 代理都挂在它上面）。
 *
 * 返回键：OnBackPressedDispatcher 里先给 WebView 回退机会（SPA 内 history），
 * 不可回退才走默认退出。
 *
 * 状态栏：沉浸式全屏（2026-12-02 复刻 Polaris 方案重启）——四件套：
 * setDecorFitsSystemWindows(false) + 透明系统栏 + insetsController.hide(systemBars)
 * + BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE（下拉临时显示、松手自动收起）。
 * 兜底：onWindowFocusChanged 每次重申（旧版三通道在国产 ROM 上被窗口焦点周期
 * 重置后回退；这次钩子挂在焦点回调上对症，且补上 Polaris 特有的 SWIPE 行为与
 * edge-to-edge，见 docs/apk-release-guide.md 坑#7 的历史教训）。
 */
public class MainActivity extends BridgeActivity {

    public static final String PREFS = "plite.server";
    public static final String KEY_URL = "url";
    /** 标记本次进程已挂引导拦截（防 onResume 多次重复 setWebViewClient） */
    private boolean bootstrapHooked = false;
    /** 标记本次进程已挂返回键拦截（onCreate 一次） */
    private boolean backHooked = false;
    /** 当前电脑源（连接档），作为外链同源判定基准；null = 引导档（localhost 内嵌页） */
    private volatile String currentServerUrl = null;

    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        // 沉浸式全屏①：edge-to-edge（内容绘制到系统栏后面）+ 透明系统栏。
        // 必须在 super.onCreate 前设 decorFitsSystemWindows（Polaris 同款顺序）。
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        super.onCreate(savedInstanceState);
        // 沉浸式全屏②：默认隐藏系统栏，下拉临时显示、松手自动收起（SWIPE 行为）
        applyImmersive(window);
        if (!backHooked) {
            backHooked = true;
            // 硬件返回键：WebView 能回退（SPA 内部 history）就先回退页面，
            // 否则交还系统默认（退出 Activity）。浮层关闭由 JS 侧 history 防御承接。
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        setEnabled(false);
                        getOnBackPressedDispatcher().onBackPressed();
                        setEnabled(true);
                    }
                }
            });
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // 沉浸式全屏③：onResume 重申（切后台回来系统栏会复显，Polaris 同款）
        applyImmersive(getWindow());
        if (getBridge() == null) return; // bridge 未就绪（极早生命周期），下次 onResume 再试

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String serverUrl = prefs.getString(KEY_URL, "");
        WebView webView = getBridge().getWebView();

        if (serverUrl != null && !serverUrl.isEmpty()) {
            // 已配置：直接进电脑源（连接档）。每次 onResume 幂等——已在目标源则不重复加载
            currentServerUrl = serverUrl;
            String current = webView.getUrl();
            if (current == null || !current.startsWith(serverUrl)) {
                webView.loadUrl(serverUrl, java.util.Collections.emptyMap());
            }
            hookClientOnce(webView);
        } else if (!bootstrapHooked) {
            // 未配置：落在内嵌引导页（https://localhost），同样挂统一 client 拦 plite://
            hookClientOnce(webView);
        }
    }

    /** 沉浸式全屏统一入口：hide 系统栏 + SWIPE 临时显示行为。幂等可重申。 */
    private void applyImmersive(Window window) {
        if (window == null) return;
        WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, window.getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
    }

    /**
     * 沉浸式全屏④兜底：窗口焦点回调重申。
     * 国产 ROM 上焦点周期切换（WebView focus 变更/对话框等）会重置系统栏可见性，
     * 旧版（2026-11）只重申 onResume 抗不住，在这里逐次对症重申。
     */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive(getWindow());
    }

    /** 统一 client：plite:// 引导协议 + 同源/跨源判定 + 资源拦截委托。只挂一次。 */
    private void hookClientOnce(WebView webView) {
        if (bootstrapHooked) return;
        bootstrapHooked = true;
        // WebView 默认不处理 <a download>：不设 DownloadListener 时点击毫无反应。
        // 统一交给系统 DownloadManager（通知栏可见、落公共 Download/ 目录）。
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                String name = "plite-download";
                try {
                    if (contentDisposition != null) {
                        int i = contentDisposition.indexOf("filename=");
                        if (i >= 0) {
                            name = contentDisposition.substring(i + 9).replace("\"", "").trim();
                        }
                    }
                } catch (Exception ignored) { }
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                String cookie = android.webkit.CookieManager.getInstance().getCookie(url);
                if (cookie != null) req.addRequestHeader("cookie", cookie);
                req.setTitle(name);
                req.setDescription("polaris-lite 下载");
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                getSystemService(DownloadManager.class).enqueue(req);
            } catch (Exception ignored) { }
        });
        final BridgeWebViewClient capClient = getBridge().getWebViewClient();
        webView.setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return decideNavigation(view, request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return decideNavigation(view, Uri.parse(url));
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // 本地服务器资产/JS 注入/CapacitorHttp 代理都挂在 Capacitor client 上，必须委托
                return capClient.shouldInterceptRequest(view, request);
            }
        });
    }

    /**
     * 导航判定：true = 原生已处理（外链抛浏览器/引导协议），false = WebView 正常加载。
     * 同源基准 = currentServerUrl（连接档）或 https://localhost（引导档）。
     */
    private boolean decideNavigation(WebView view, Uri url) {
        String s = url != null ? url.toString() : null;
        if (s != null && s.startsWith("plite://set-server")) {
            return handleMaybePliteUrl(view, s);
        }
        String scheme = url != null ? url.getScheme() : null;
        if ("data".equals(scheme) || "blob".equals(scheme) || "plite".equals(scheme)) {
            return false; // 交 WebView（与 Bridge.launchIntent 的 data/blob 口径一致）
        }
        if ("http".equals(scheme) || "https".equals(scheme)) {
            Uri base = Uri.parse(currentServerUrl != null ? currentServerUrl : "https://localhost/");
            String baseHost = base.getHost();
            String urlHost = url.getHost();
            boolean sameOrigin = baseHost != null && baseHost.equals(urlHost) && base.getScheme().equals(scheme);
            if (!sameOrigin) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ignored) { }
                return true;
            }
        }
        return false;
    }

    /** 引导页提交：plite://set-server?u=<encoded url> → 原生存址并切源 */
    private boolean handleMaybePliteUrl(WebView view, String url) {
        try {
            String u = Uri.parse(url).getQueryParameter("u");
            if (u != null && u.startsWith("http")) {
                if (!u.endsWith("/")) u = u + "/";
                getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_URL, u).apply();
                currentServerUrl = u;
                view.loadUrl(u, java.util.Collections.emptyMap());
                return true;
            }
        } catch (Exception ignored) { }
        return false;
    }
}
