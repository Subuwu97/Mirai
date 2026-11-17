package net.mirai.hikari;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.PermissionRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.http.SslError;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Locale;

public final class MainActivity extends Activity {
    private static final String SERVER_KEY = "server_url";
    private static final String DEFAULT_SERVER_URL = "https://hikari.hy-rain.net";
    private static final int FILE_PICKER_REQUEST = 4101;
    private static final int WEB_PERMISSION_REQUEST = 4102;
    private static final int NAVY = Color.rgb(10, 15, 36);
    private static final int ACCENT = Color.rgb(124, 141, 255);
    private static final int TEXT = Color.rgb(230, 239, 255);

    private FrameLayout root;
    private WebView webView;
    private String serverUrl;
    private ValueCallback<Uri[]> filePathCallback;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private PermissionRequest pendingPermissionRequest;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(NAVY);
        getWindow().setNavigationBarColor(NAVY);
        serverUrl = getPreferences(MODE_PRIVATE).getString(SERVER_KEY, DEFAULT_SERVER_URL);
        if (serverUrl == null || serverUrl.isEmpty()) {
            showSetup(null);
        } else {
            showWeb();
        }
    }

    private void showSetup(String previousValue) {
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER_VERTICAL);
        page.setPadding(dp(28), dp(28), dp(28), dp(28));
        page.setBackgroundColor(NAVY);
        page.setFocusableInTouchMode(true);

        TextView title = new TextView(this);
        title.setText(R.string.setup_title);
        title.setTextColor(TEXT);
        title.setTextSize(28);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        page.addView(title, matchWrap());

        TextView detail = new TextView(this);
        detail.setText("Enter the address of your Hikari server. The app connects to your own server.");
        detail.setTextColor(Color.rgb(169, 175, 207));
        detail.setTextSize(16);
        LinearLayout.LayoutParams detailParams = matchWrap();
        detailParams.topMargin = dp(12);
        page.addView(detail, detailParams);

        EditText address = new EditText(this);
        address.setId(View.generateViewId());
        address.setSingleLine(true);
        address.setHint(R.string.setup_hint);
        address.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(previousValue == null ? DEFAULT_SERVER_URL : previousValue);
        address.setSelectAllOnFocus(true);
        address.setTextColor(TEXT);
        address.setHintTextColor(Color.rgb(130, 138, 177));
        address.setTextSize(18);
        address.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams addressParams = matchWrap();
        addressParams.topMargin = dp(28);
        page.addView(address, addressParams);

        Button connect = new Button(this);
        connect.setId(View.generateViewId());
        connect.setText(R.string.connect);
        connect.setTextSize(16);
        connect.setAllCaps(false);
        connect.setTextColor(NAVY);
        connect.setBackgroundTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        LinearLayout.LayoutParams connectParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        connectParams.topMargin = dp(16);
        page.addView(connect, connectParams);

        TextView help = new TextView(this);
        help.setText("Google TV: use the remote to select the address field, enter your server, then choose Connect.");
        help.setTextColor(Color.rgb(169, 175, 207));
        help.setTextSize(14);
        LinearLayout.LayoutParams helpParams = matchWrap();
        helpParams.topMargin = dp(20);
        page.addView(help, helpParams);

        page.setFocusableInTouchMode(true);
        connect.setOnClickListener(v -> connectTo(address.getText().toString()));
        address.setOnEditorActionListener((v, actionId, event) -> {
            connectTo(address.getText().toString());
            return true;
        });

        root = new FrameLayout(this);
        root.addView(page, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        address.requestFocus();
        address.setNextFocusDownId(connect.getId());
        connect.setNextFocusUpId(address.getId());
    }

    private void connectTo(String raw) {
        String normalized = normalizeServer(raw);
        if (normalized == null) {
            Toast.makeText(this, R.string.invalid_server, Toast.LENGTH_LONG).show();
            return;
        }

        Uri uri = Uri.parse(normalized);
        if ("http".equalsIgnoreCase(uri.getScheme())) {
            new AlertDialog.Builder(this)
                    .setTitle(R.string.http_warning_title)
                    .setMessage(R.string.http_warning)
                    .setNegativeButton(R.string.cancel, (dialog, which) -> { })
                    .setPositiveButton(R.string.continue_label, (dialog, which) -> saveAndOpen(normalized))
                    .show();
        } else {
            saveAndOpen(normalized);
        }
    }

    private String normalizeServer(String raw) {
        if (raw == null) return null;
        String value = raw.trim();
        if (value.isEmpty()) return null;
        if (!value.contains("://")) value = "https://" + value;
        Uri uri = Uri.parse(value);
        String scheme = uri.getScheme();
        if (scheme == null || (!scheme.equalsIgnoreCase("https") && !scheme.equalsIgnoreCase("http"))
                || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getQuery() != null || uri.getFragment() != null) {
            return null;
        }
        String path = uri.getPath();
        if (path != null && !path.isEmpty() && !"/".equals(path)) return null;
        return new Uri.Builder()
                .scheme(scheme.toLowerCase(Locale.ROOT))
                .encodedAuthority(uri.getEncodedAuthority())
                .build()
                .toString();
    }

    private void saveAndOpen(String url) {
        serverUrl = url;
        getPreferences(MODE_PRIVATE).edit().putString(SERVER_KEY, url).apply();
        showWeb();
    }

    private void showWeb() {
        root = new FrameLayout(this);

        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setBackgroundColor(NAVY);

        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setPadding(dp(16), dp(4), dp(12), dp(4));
        toolbar.setBackgroundColor(NAVY);

        TextView brand = new TextView(this);
        brand.setText("HIKARI");
        brand.setTextColor(TEXT);
        brand.setTextSize(15);
        brand.setLetterSpacing(0.18f);
        brand.setTypeface(null, android.graphics.Typeface.BOLD);
        toolbar.addView(brand, new LinearLayout.LayoutParams(0, dp(48), 1f));

        Button serverButton = new Button(this);
        serverButton.setText(R.string.change_server);
        serverButton.setAllCaps(false);
        serverButton.setTextSize(13);
        serverButton.setOnClickListener(v -> showSetup(serverUrl));
        toolbar.addView(serverButton, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)));

        webView = new WebView(this);
        webView.setBackgroundColor(NAVY);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if (isAllowedOrigin(target)) return false;
                if (request.isForMainFrame()) openExternal(target);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                injectFocusStyle(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    Toast.makeText(MainActivity.this, R.string.loading_error, Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                Toast.makeText(MainActivity.this, "The server certificate could not be verified.", Toast.LENGTH_LONG).show();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> requestWebPermissions(request));
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                String[] acceptTypes = params.getAcceptTypes();
                java.util.ArrayList<String> filteredTypes = new java.util.ArrayList<>();
                if (acceptTypes != null) {
                    for (String type : acceptTypes) {
                        if (type != null && !type.trim().isEmpty()) filteredTypes.add(type.trim());
                    }
                }
                if (filteredTypes.size() == 1) {
                    pick.setType(filteredTypes.get(0));
                } else if (!filteredTypes.isEmpty()) {
                    pick.setType("*/*");
                    pick.putExtra(Intent.EXTRA_MIME_TYPES, filteredTypes.toArray(new String[0]));
                } else {
                    pick.setType("*/*");
                }
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                        params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(pick, FILE_PICKER_REQUEST);
                } catch (android.content.ActivityNotFoundException e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "No file picker is available on this device.", Toast.LENGTH_LONG).show();
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                root.addView(customView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                customView.bringToFront();
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    getWindow().getInsetsController().hide(
                            android.view.WindowInsets.Type.statusBars() | android.view.WindowInsets.Type.navigationBars());
                }
            }

            @Override
            public void onHideCustomView() {
                hideCustomView();
            }

        });

        page.addView(toolbar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(56)));
        page.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(page, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        webView.loadUrl(serverUrl);
        webView.requestFocus();
    }

    private boolean isAllowedOrigin(Uri target) {
        String scheme = target.getScheme();
        if (scheme == null || (!scheme.equalsIgnoreCase("https") && !scheme.equalsIgnoreCase("http"))) return false;

        Uri base = Uri.parse(serverUrl);
        String currentHost = target.getHost();
        String serverHost = base.getHost();
        if (currentHost == null || serverHost == null) return false;
        if (currentHost.equalsIgnoreCase(serverHost)) return true;

        // Standard Mirai suite sites share the same parent domain for sign-in and app integrations.
        String lowerServer = serverHost.toLowerCase(Locale.ROOT);
        int separator = lowerServer.indexOf('.');
        if (separator > 0) {
            String appName = lowerServer.substring(0, separator);
            if (appName.equals("tsunami") || appName.equals("hikari") || appName.equals("soralab")) {
                String domain = serverHost.substring(separator + 1);
                return currentHost.equalsIgnoreCase("accounts." + domain)
                        || currentHost.equalsIgnoreCase("tsunami." + domain)
                        || currentHost.equalsIgnoreCase("hikari." + domain)
                        || currentHost.equalsIgnoreCase("soralab." + domain);
            }
        }
        return false;
    }

    private void openExternal(Uri target) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, target));
        } catch (android.content.ActivityNotFoundException ignored) {
            Toast.makeText(this, "No app can open this link.", Toast.LENGTH_SHORT).show();
        }
    }

    private void injectFocusStyle(WebView view) {
        String js = "(function(){if(document.getElementById('hikari-native-focus'))return;"
                + "var s=document.createElement('style');s.id='hikari-native-focus';"
                + "s.textContent=':focus-visible{outline:4px solid #7C8DFF!important;outline-offset:3px!important;}"
                + "button,a,[role=button],input,select,video{scroll-margin:24px!important;}'"
                + ";document.head.appendChild(s);})()";
        view.evaluateJavascript(js, null);
    }

    private void hideCustomView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().getInsetsController().show(
                    android.view.WindowInsets.Type.statusBars() | android.view.WindowInsets.Type.navigationBars());
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN && event.getKeyCode() == KeyEvent.KEYCODE_MENU) {
            showSetup(serverUrl);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            hideCustomView();
        } else if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else if (serverUrl != null) {
            showSetup(serverUrl);
        } else {
            super.onBackPressed();
        }
    }

    private void requestWebPermissions(PermissionRequest request) {
        Uri origin = request.getOrigin();
        Uri appOrigin = Uri.parse(serverUrl);
        if (origin == null || appOrigin.getHost() == null || !appOrigin.getHost().equalsIgnoreCase(origin.getHost())) {
            request.deny();
            return;
        }
        java.util.ArrayList<String> resources = new java.util.ArrayList<>();
        java.util.ArrayList<String> permissions = new java.util.ArrayList<>();
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                resources.add(resource);
                if (!permissions.contains(android.Manifest.permission.CAMERA)) permissions.add(android.Manifest.permission.CAMERA);
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                resources.add(resource);
                if (!permissions.contains(android.Manifest.permission.RECORD_AUDIO)) permissions.add(android.Manifest.permission.RECORD_AUDIO);
            }
        }
        if (resources.isEmpty()) { request.deny(); return; }
        boolean granted = true;
        for (String permission : permissions) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && checkSelfPermission(permission) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                granted = false; break;
            }
        }
        if (granted) request.grant(resources.toArray(new String[0]));
        else if (pendingPermissionRequest == null) {
            pendingPermissionRequest = request;
            requestPermissions(permissions.toArray(new String[0]), WEB_PERMISSION_REQUEST);
        } else request.deny();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != WEB_PERMISSION_REQUEST || pendingPermissionRequest == null) return;
        boolean granted = grantResults.length > 0;
        for (int result : grantResults) if (result != android.content.pm.PackageManager.PERMISSION_GRANTED) { granted = false; break; }
        if (granted) {
            java.util.ArrayList<String> resources = new java.util.ArrayList<>();
            for (String resource : pendingPermissionRequest.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) || PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) resources.add(resource);
            }
            if (!resources.isEmpty()) pendingPermissionRequest.grant(resources.toArray(new String[0]));
            else pendingPermissionRequest.deny();
        } else pendingPermissionRequest.deny();
        pendingPermissionRequest = null;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_PICKER_REQUEST) return;
        if (filePathCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clips = data.getClipData();
            if (clips != null && clips.getItemCount() > 0) {
                result = new Uri[clips.getItemCount()];
                for (int i = 0; i < clips.getItemCount(); i++) {
                    result[i] = clips.getItemAt(i).getUri();
                }
            } else {
                Uri uri = data.getData();
                if (uri != null) result = new Uri[] { uri };
            }
        }
        filePathCallback.onReceiveValue(result);
        filePathCallback = null;
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private int dp(float value) {
        return (int) (value * getResources().getDisplayMetrics().density + 0.5f);
    }
}
