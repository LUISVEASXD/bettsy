import '@fontsource/cormorant-garamond/300.css';
import '@fontsource/cormorant-garamond/400.css';
import '@fontsource/hanken-grotesk/400.css';
import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/pinyon-script/400.css';

import '../shared/base.css';
import './selector.css';

import { mountReadingProgress } from '../shared/progress';
import { mountReveal } from '../shared/reveal';

mountReveal();
mountReadingProgress();
