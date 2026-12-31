# Local QUIC client

Use a dedicated clean Win64 build tree and an x64 Visual Studio developer command prompt. Set DEP to the absolute extracted client package directory from the server tests/transport/Test-Transport.ps1 (verified MsQuic 2.6.5). Run from the client repository root.

```bat
set "U=%CD%\src\external\3rd\library\udplibrary"
pushd "%DEP%"
cl /nologo /LD /EHsc /O2 /std:c++17 /DWIN32 /DNDEBUG /DSWG_DATAGRAM_DRIVER /FIstdio.h /Ibuild/native/include /I"%U%" "%U%\quic\SwgQuic.cpp" "%U%\UdpLibrary.cpp" /Fe:SwgQuicNative.dll /link build/native/lib/x64/msquic.lib ws2_32.lib winmm.lib
popd
set CL=/DSWG_DATAGRAM_DRIVER /DSWG_MSQUIC_RUNTIME
set _LINK_="%DEP%\SwgQuicNative.lib"
python tools/build-vs2026/build.py --x64 --native-scene --client-only
```

Exit that shell before ordinary builds. Stage src/compile/x64/SwgClient/Release/SwgClient_r.exe in a private game directory alongside SwgQuicNative.dll, build/native/bin/x64/msquic.dll from DEP and the trusted public quic-ca.crt. Publish the accounts repository's Swg.LoginProbe under account-login/ as a Windows executable. This build starts the local Keycloak test automatically. Use the server's isolated native profile. The HUD reports world QUIC round-trip milliseconds and estimated cumulative outgoing packet loss, with -- for unavailable samples.

## Remote development galaxy

Set SWG_QUIC_IPV4 to the isolated Docker host's LAN IPv4 address for this process and install its public game CA as quic-remote-ca.crt next to the executable. The test uses UDP 45453 and 45463 with the TLS name swg-test.invalid. The Keycloak helper remains on the workstation. See tests/transport/docker/README.md in the server repository. Unset SWG_QUIC_IPV4 to return to local mode.
Set `SWG_QUIC_CLUSTER` to the exact advertised galaxy name if the server overrides its display name. It defaults to `swg`. The test client checks the name and expected endpoint before handing the world connection to the game. Set `SWG_QUIC_API_PORT` to the local browser bridge port when the account service runs remotely.

The launcher can override the remote UDP ports with `SWG_QUIC_LOGIN_PORT` and `SWG_QUIC_WORLD_PORT` for each process. The private inner endpoints stay fixed. Rebuild SwgQuicNative.dll together with the game. Back at character selection exits browser-based Win64 sessions and leaves the launcher running. Legacy password-based clients retain the login-screen transition.
