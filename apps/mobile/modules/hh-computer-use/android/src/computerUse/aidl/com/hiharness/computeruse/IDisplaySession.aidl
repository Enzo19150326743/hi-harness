package com.hiharness.computeruse;

import android.view.Surface;

interface IDisplaySession {
    int create(in Surface surface, int width, int height, int dpi);
    void releaseDisplay();
    boolean launch(String packageName, String className);
    boolean key(int code);
    boolean touch(int action, long downTime, float x, float y);
    oneway void previewTouch(int displayId, int action, long downTime, float x, float y);
    oneway void shutdown();
}
