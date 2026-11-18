// The page on this computer, served by the background service for `mypi ui`.
import { mountMyPi } from './app.js';
import { localHost } from './local-host.js';

mountMyPi(document.getElementById('root')!, localHost);
