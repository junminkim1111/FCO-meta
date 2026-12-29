import {registerRoot, Composition} from 'remotion';
import {Film} from './Film.jsx';
import {F} from './beats.js';
registerRoot(() => <Composition id="Film" component={Film} width={1920} height={1080} fps={60} durationInFrames={F(108)} />);
