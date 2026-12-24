import {Composition} from 'remotion';
import {Promo, TOTAL} from './Promo';
import {Promo as PromoV1, TOTAL as TOTAL_V1} from './PromoV1';

export const Root = () => (
  <>
    <Composition id="FclmPromo" component={Promo} durationInFrames={TOTAL} fps={30} width={1920} height={1080} />
    <Composition id="FclmPromoV1" component={PromoV1} durationInFrames={TOTAL_V1} fps={30} width={1920} height={1080} />
  </>
);
