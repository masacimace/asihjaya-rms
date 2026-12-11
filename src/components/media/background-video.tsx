import { stat } from "node:fs/promises";
import { join } from "node:path";

import { BackgroundVideoPlayer } from "@/components/media/background-video-player";

export async function BackgroundVideo({
  fileName,
  opacity = 0.8,
}: {
  fileName: string;
  opacity?: number;
}) {
  const name = fileName.trim();
  if (!/^[\w-][\w .-]*\.(mp4|webm)$/i.test(name)) return null;

  const filePath = join(process.cwd(), "public", "video", name);
  const file = await stat(filePath).catch(() => null);
  if (!file?.isFile() || file.size === 0) return null;

  return (
    <BackgroundVideoPlayer
      src={`/video/${encodeURIComponent(name)}`}
      opacity={opacity}
    />
  );
}
