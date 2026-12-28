// Every page of the local app 1280 pixels wide, in light and dark: see pages.test.ts.
import { SIZES, everyPage, pages } from '../helpers/local-pages.js';

pages(() => everyPage(SIZES[0]!));
