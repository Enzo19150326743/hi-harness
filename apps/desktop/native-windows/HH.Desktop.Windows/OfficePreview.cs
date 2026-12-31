using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms.Integration;
using Microsoft.Win32;

namespace HH.Desktop.Windows;

// Only use a locally registered out-of-process preview handler. Never launch the document.
internal sealed class OfficePreview : WindowsFormsHost
{
    private const string Preview = @"\shellex\{8895b1c6-b41f-4c1c-a562-0d564250836f}";
    private readonly System.Windows.Forms.Panel surface = new();
    private IPreviewHandler? handler;

    internal OfficePreview()
    {
        Child = surface;
        surface.Resize += (_, _) => {
            if (handler == null) return;
            var rect = Bounds();
            try { handler.SetRect(ref rect); }
            catch (COMException) { Release(); }
        };
    }

    private Rect Bounds() => new() { Right = surface.ClientSize.Width, Bottom = surface.ClientSize.Height };

    internal void LoadDocument(string path)
    {
        var ext = Path.GetExtension(path);
        using var key = Registry.ClassesRoot.OpenSubKey(ext);
        var prog = key?.GetValue(null) as string;
        foreach (var prefix in new[] { ext, prog, @"SystemFileAssociations\" + ext }) {
            if (string.IsNullOrEmpty(prefix)) continue;
            using var registration = Registry.ClassesRoot.OpenSubKey(prefix + Preview);
            if (!Guid.TryParse(registration?.GetValue(null) as string, out var clsid)) continue;
            var iid = typeof(IPreviewHandler).GUID;
            Marshal.ThrowExceptionForHR(CoCreateInstance(ref clsid, IntPtr.Zero, 4, ref iid, out var instance));
            handler = instance;
            if (handler is not IInitializeWithFile initializer) throw new InvalidDataException();
            initializer.Initialize(path, 0); // STGM_READ
            var rect = Bounds();
            handler.SetWindow(surface.Handle, ref rect);
            handler.DoPreview();
            return;
        }
        throw new InvalidDataException();
    }

    private void Release()
    {
        if (handler is not { } instance) return;
        handler = null;
        try { instance.Unload(); }
        catch (COMException) { /* The preview process may have already exited. */ }
        finally { Marshal.ReleaseComObject(instance); }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) Release();
        base.Dispose(disposing);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("ole32.dll")]
    private static extern int CoCreateInstance(ref Guid clsid, IntPtr outer, uint context, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IPreviewHandler instance);
    [ComImport, Guid("B7D14566-0509-4CCE-A71F-0A554233BD9B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IInitializeWithFile { void Initialize([MarshalAs(UnmanagedType.LPWStr)] string path, uint mode); }
    [ComImport, Guid("8895B1C6-B41F-4C1C-A562-0D564250836F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPreviewHandler
    {
        void SetWindow(IntPtr window, ref Rect rect);
        void SetRect(ref Rect rect);
        void DoPreview();
        void Unload();
    }
}
