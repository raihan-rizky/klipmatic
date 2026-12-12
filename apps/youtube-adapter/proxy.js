import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

// youtubei.js and Node fetch share Undici's global dispatcher.
// EnvHttpProxyAgent also respects NO_PROXY for local services.
setGlobalDispatcher(new EnvHttpProxyAgent());
