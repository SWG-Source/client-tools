// relay_pre.js: page configuration for relay_test under node (the browser sends Origin itself).
Module.SWG_UDP_RELAY_URL = process.env.SWG_UDP_RELAY_URL;
Module.SWG_UDP_WEBSOCKET = url => new WebSocket(url, { headers: { origin: process.env.SWG_UDP_ORIGIN } });
