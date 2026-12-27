// People, threads and Your MyPi in every state, 1280 pixels wide, in light and dark: see pages.test.ts.
import { SIZES, everyState, pages } from '../helpers/local-pages.js';

pages(() => everyState(SIZES[0]!));
