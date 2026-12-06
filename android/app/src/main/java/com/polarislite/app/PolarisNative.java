package com.polarislite.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.webkit.JavascriptInterface;

import java.security.SecureRandom;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

/**
 * 原生能力桥（经 WebView.addJavascriptInterface 暴露为 window.PolarisNative）。
 *
 * 为什么需要（2026-12-06 实测）：安卓 WebView 对 navigator.clipboard.readText() 没有
 * 「clipboard-read」授权界面，Capacitor 的 WebChromeClient 也没有任何剪贴板授权路径，
 * 所以网页端恒为 "Read permission denied"；而且 AI 是远程下发指令，页面上没有用户手势。
 * 网页 API 无解，只能由原生 ClipboardManager 代读（应用在前台且有窗口焦点时系统允许）。
 *
 * 安全模型——桥对象对 WebView 内**所有 frame** 可见（包括页面里被嵌进来的跨源 iframe），
 * 所以不能「挂上去就人人可读」，这里两道闸：
 * 1) 主框架专属令牌：每次主文档开始加载时重新生成，仅在 onPageFinished 时用
 *    evaluateJavascript 注入**主框架**（它只跑主框架，子框架拿不到）。调用必须带上令牌。
 *    换页即换令牌，旧页/旧 iframe 手里的令牌立刻作废。
 * 2) 页面源白名单：主文档地址必须是当前电脑源（反代的 http://127.0.0.1:port/ 或直连源），
 *    引导页（https://localhost）与其他源一律拒绝。
 *
 * 返回值约定：null = 未授权给本页 / 暂不可用（网页端据此退回网页 API 并给出原因）；
 * "" = 剪贴板确实为空。
 */
public class PolarisNative {

    public static final String JS_NAME = "PolarisNative";
    /** 令牌在页面里的全局变量名 */
    public static final String TOKEN_JS = "__pliteNativeToken";
    /** 读剪贴板切回主线程的最长等待 */
    private static final long READ_TIMEOUT_SECONDS = 2;

    private final MainActivity activity;
    /** 主框架专属令牌：每次主文档开始加载时重新生成 */
    private volatile String token = newToken();
    /** 主文档地址（仅主框架回调更新），用于页面源白名单 */
    private volatile String topUrl = "";

    PolarisNative(MainActivity activity) {
        this.activity = activity;
    }

    private static String newToken() {
        return Long.toHexString(new SecureRandom().nextLong()) + Long.toHexString(System.nanoTime());
    }

    /** 主文档开始加载：换令牌（旧页手里的令牌作废） */
    void onPageStarted(String url) {
        token = newToken();
        if (url != null) topUrl = url;
    }

    /** 主文档加载完成：把当前令牌注入**主框架**（evaluateJavascript 只作用于主框架） */
    void onPageFinished(android.webkit.WebView view) {
        if (view.getUrl() != null) topUrl = view.getUrl();
        view.evaluateJavascript("window." + TOKEN_JS + "=" + quote(token) + ";", null);
    }

    /** 读系统剪贴板文本。@JavascriptInterface 方法在 WebView 的后台线程被调用。 */
    @JavascriptInterface
    public String readClipboard(String providedToken) {
        // 令牌用 equals 之前先判空与长度，避免把「令牌尚未生成」误当成匹配
        if (providedToken == null || token.isEmpty() || !providedToken.equals(token)) return null;
        if (!pageAllowed()) return null;
        // ClipboardManager 的读取要求调用方是「有窗口焦点的应用」；统一切回主线程读，
        // 后台线程限时等待，拿不到就按不可用处理（绝不抛到 JS 侧）。
        final FutureTask<String> task = new FutureTask<>(this::readClipboardOnMain);
        activity.runOnUiThread(task);
        try {
            return task.get(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (Exception e) {
            return null;
        }
    }

    private boolean pageAllowed() {
        String base = activity.pageOrigin();
        return base != null && !topUrl.isEmpty() && topUrl.startsWith(base);
    }

    /**
     * 写系统剪贴板文本（与 readClipboard 同款两道闸）。
     * 背景（2026-12-06 实测）：Android 15/16 收紧后，无用户手势的
     * document.execCommand("copy") 也被系统拒绝——AI 远程下发的写指令
     * 在网页侧无解，只能原生 ClipboardManager 代写。
     * 返回 "ok" / null（null = 未授权或失败，网页端退回 copyText 兜底）。
     */
    @JavascriptInterface
    public String writeClipboard(String providedToken, String text) {
        if (providedToken == null || token.isEmpty() || !providedToken.equals(token)) return null;
        if (!pageAllowed() || text == null) return null;
        final String payload = text;
        final FutureTask<Boolean> task = new FutureTask<>(() -> {
            try {
                ClipboardManager cm =
                    (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) return false;
                cm.setPrimaryClip(ClipData.newPlainText("polaris", payload));
                return true;
            } catch (Exception e) {
                return false;
            }
        });
        activity.runOnUiThread(task);
        try {
            return Boolean.TRUE.equals(task.get(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)) ? "ok" : null;
        } catch (Exception e) {
            return null;
        }
    }

    private String readClipboardOnMain() {
        ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null || !cm.hasPrimaryClip()) return "";
        ClipData.Item item = cm.getPrimaryClip().getItemAt(0);
        if (item == null) return "";
        CharSequence text = item.getText();
        if (text == null) text = item.coerceToText(activity);
        return text == null ? "" : text.toString();
    }

    /** JS 字符串字面量转义（令牌是十六进制串，这里只是防御性处理） */
    private static String quote(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }
}
