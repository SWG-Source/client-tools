# Requirements

Keep the Web Client source and your SWG installation in separate folders. The build produces the program your browser runs. Your installation supplies the maps, models, sounds and server patches.

## Web Client build

Use **Linux or WSL2** with Node.js 24 or later, Emscripten 7.0.5 and Python 3.10 or later with libclang. You can build and test the Web Client without game files.

[Install the tools](../native/README.md#toolchain), then [build the client](../native/README.md#first-build). Wait for `Built native-app.` before starting the gateway. A failed build can leave an older copy in place.

Already have a build? Check that `native-app/` contains both `SwgClient.mjs` and `SwgClient.wasm` from the same build.

## Server connection

Update your SWG installation with your server’s launcher. You’ll need an account on that server and a version of Chrome or Edge with WebGL 2 and shared 64-bit WebAssembly memory.

1. In the folder containing `server.js`, run `npm run web`. Leave the terminal open while you play.
2. Open the address next to **SWG Web Client**. The default is `http://127.0.0.1:8787/`.
3. Select **Choose client folder**. Choose your patched SWG installation, the one with `client.cfg` and the game archives. In WSL2, [use the Linux path](PLAYING.md#game-files).
4. Select **Use folder**. When **Game files ready** appears, check the path and [sign in](PLAYING.md#server-and-sign-in).

Log out in the game before you stop the gateway with `Ctrl+C`.

## Windows launcher

On Windows, [Start Web Client.cmd](../Start%20Web%20Client.cmd) detects the build in `native-app/`. If you keep the build elsewhere, [set its path when you start the gateway](TOOLS-CLI-REFERENCE.md#build-and-launch-commands).

---

[Contents](README.md) · [Build instructions →](../native/README.md)
