package com.graphicmismatch.respite;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;

/** Images on the Android clipboard, which a WebView can't reach by itself. Data is plain base64. */
@CapacitorPlugin(name = "ImageClipboard")
public class ImageClipboardPlugin extends Plugin {
    private static final int MAX_BYTES = 32 * 1024 * 1024;

    private ClipboardManager clipboard() {
        return (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
    }

    /** { data: PNG } */
    @PluginMethod
    public void write(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("no data");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), "clipboard");
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete();
            File file = new File(dir, "respite-" + System.currentTimeMillis() + ".png"); // new name, so other apps don't show a cached one
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(Base64.decode(data, Base64.DEFAULT));
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            clipboard().setPrimaryClip(ClipData.newUri(getContext().getContentResolver(), "Respite", uri));
            call.resolve();
        } catch (Exception e) {
            call.reject("clipboard write failed", e);
        }
    }

    /** -> { data, type }, or {} when there's no image on the clipboard. */
    @PluginMethod
    public void read(PluginCall call) {
        JSObject res = new JSObject();
        try {
            ClipData clip = clipboard().getPrimaryClip();
            Uri uri = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getUri();
            ContentResolver resolver = getContext().getContentResolver();
            String type = uri == null || !"content".equals(uri.getScheme()) ? null : resolver.getType(uri);
            if (type != null && type.startsWith("image/")) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                try (InputStream in = resolver.openInputStream(uri)) {
                    if (in == null) throw new Exception("can't open image");
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        if (out.size() > MAX_BYTES) throw new Exception("image too big");
                    }
                }
                res.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                res.put("type", type);
            }
            call.resolve(res);
        } catch (Exception e) {
            call.reject("clipboard read failed", e);
        }
    }
}
