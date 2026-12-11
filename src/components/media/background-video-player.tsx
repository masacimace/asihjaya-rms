"use client";

import { useState } from "react";

export function BackgroundVideoPlayer({
  src,
  opacity,
}: {
  src: string;
  opacity: number;
}) {
  const [playing, setPlaying] = useState(false);

  return (
    <video
      src={src}
      ref={(video) => {
        // Autoplay can start before React attaches the playing handler.
        if (video && !video.paused && video.readyState >= video.HAVE_CURRENT_DATA) {
          setPlaying(true);
        }
      }}
      autoPlay
      muted
      loop
      playsInline
      disablePictureInPicture
      tabIndex={-1}
      onPlaying={() => setPlaying(true)}
      onEmptied={() => setPlaying(false)}
      onError={() => setPlaying(false)}
      className="size-full object-cover transition-opacity duration-500"
      style={{ opacity: playing ? opacity : 0 }}
    />
  );
}
