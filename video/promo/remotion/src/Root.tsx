import { Composition } from "remotion";
import { DURATION, FPS, Promo, SIZE } from "./Promo";

export const RemotionRoot: React.FC = () => {
  return <Composition id="Promo" component={Promo} durationInFrames={Math.round(DURATION * FPS)} fps={FPS} width={SIZE} height={SIZE} />;
};
