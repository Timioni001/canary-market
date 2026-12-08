import { Composition } from "remotion";
import { Pitch } from "./Pitch";
import edl from "../public/edl.json";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="Pitch"
      component={Pitch}
      durationInFrames={edl.frames}
      fps={edl.fps}
      width={edl.width}
      height={edl.height}
    />
  );
};
