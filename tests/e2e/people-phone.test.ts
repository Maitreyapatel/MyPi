// People, threads and Your MyPi in every state, 390 pixels wide, as on a phone, in light and dark: see pages.test.ts.
import { SIZES, everyState, pages } from '../helpers/local-pages.js';

pages(() => everyState(SIZES[1]!));
