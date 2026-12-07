using System;
using System.Runtime.InteropServices;

// A silent render stream lets Windows attenuate other audio and restore it when the stream closes.
// https://learn.microsoft.com/windows/win32/coreaudio/stream-attenuation
public static class AiriCommunicationsAudio
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class DeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDeviceEnumerator
    {
        void EnumAudioEndpoints();
        void GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevice
    {
        void Activate(ref Guid iid, uint context, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object result);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AudioClientProperties
    {
        public uint Size;
        public int IsOffload;
        public int Category;
        public int Options;
    }

    [ComImport, Guid("726778CD-F60A-4EDA-82DE-E47610CD78AA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient2
    {
        void Initialize(int shareMode, uint flags, long duration, long periodicity, IntPtr format, IntPtr sessionGuid);
        void GetBufferSize(out uint frames);
        void GetStreamLatency();
        void GetCurrentPadding();
        void IsFormatSupported();
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod();
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle();
        void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object result);
        void IsOffloadCapable();
        void SetClientProperties(ref AudioClientProperties properties);
    }

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioRenderClient
    {
        void GetBuffer(uint frames, out IntPtr data);
        void ReleaseBuffer(uint frames, uint flags);
    }

    private static IAudioClient2 Start()
    {
        const int render = 0;
        const int communicationsRole = 2;
        const int communicationsCategory = 3;
        const uint clsctxAll = 23;
        const uint noPersist = 0x00080000;
        const uint silent = 2;
        var enumerator = (IDeviceEnumerator)new DeviceEnumerator();
        IDevice device = null;
        IAudioClient2 client = null;
        object renderClient = null;
        IntPtr format = IntPtr.Zero;
        try
        {
            enumerator.GetDefaultAudioEndpoint(render, communicationsRole, out device);
            Guid clientId = typeof(IAudioClient2).GUID;
            object result;
            device.Activate(ref clientId, clsctxAll, IntPtr.Zero, out result);
            client = (IAudioClient2)result;
            var properties = new AudioClientProperties {
                Size = (uint)Marshal.SizeOf(typeof(AudioClientProperties)), Category = communicationsCategory
            };
            client.SetClientProperties(ref properties);
            client.GetMixFormat(out format);
            client.Initialize(0, noPersist, 0, 0, format, IntPtr.Zero);
            Guid renderClientId = typeof(IAudioRenderClient).GUID;
            client.GetService(ref renderClientId, out renderClient);
            var buffer = (IAudioRenderClient)renderClient;
            uint frames;
            IntPtr data;
            client.GetBufferSize(out frames);
            buffer.GetBuffer(frames, out data);
            buffer.ReleaseBuffer(frames, silent);
            client.Start();
            return client;
        }
        catch
        {
            if (client != null) Marshal.ReleaseComObject(client);
            throw;
        }
        finally
        {
            if (renderClient != null) Marshal.ReleaseComObject(renderClient);
            if (format != IntPtr.Zero) Marshal.FreeCoTaskMem(format);
            if (device != null) Marshal.ReleaseComObject(device);
            Marshal.ReleaseComObject(enumerator);
        }
    }

    private static void Stop(ref IAudioClient2 client)
    {
        if (client == null) return;
        try { client.Stop(); }
        finally
        {
            Marshal.ReleaseComObject(client);
            client = null;
        }
    }

    public static void Run()
    {
        IAudioClient2 client = null;
        try
        {
            Console.WriteLine("ready");
            string command;
            // EOF also closes the stream if Electron quits without sending a release.
            while ((command = Console.ReadLine()) != null)
            {
                try
                {
                    if (command == "start" && client == null) client = Start();
                    if (command == "stop") Stop(ref client);
                }
                catch (COMException error) { Console.Error.WriteLine(error.Message); }
            }
        }
        finally { Stop(ref client); }
    }
}
