package com.itkamianets.sceneseek;

import android.os.Bundle;
import com.google.firebase.FirebaseApp;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        seedSharedTestAppCheckToken();
        registerPlugin(VideoDownloaderPlugin.class);
        super.onCreate(savedInstanceState);
    }

    private void seedSharedTestAppCheckToken() {
        String debugToken = BuildConfig.APP_CHECK_DEBUG_TOKEN;
        if (debugToken.isEmpty()) {
            return;
        }

        FirebaseApp app = FirebaseApp.getInstance();
        String preferencesName = "com.google.firebase.appcheck.debug.store." + app.getPersistenceKey();
        getSharedPreferences(preferencesName, MODE_PRIVATE)
            .edit()
            .putString("com.google.firebase.appcheck.debug.DEBUG_SECRET", debugToken)
            .apply();
    }
}
