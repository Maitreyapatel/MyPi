// Every page of the local app 390 pixels wide, as on a phone, in light and dark: see pages.test.ts.
import { SIZES, everyPage, pages } from '../helpers/local-pages.js';

pages(() => everyPage(SIZES[1]!));
