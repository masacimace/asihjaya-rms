"use client";

import { useEffect, useRef, useState } from "react";

export function BackgroundVideoPlayer({
  src,
  opacity,
}: {
  src: string;
  opacity: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncVideo = () => {
      if (reducedMotion.matches) {
        video.removeAttribute("src");
        video.load();
      } else {
        video.src = src;
      }
    };

    syncVideo();
    reducedMotion.addEventListener("change", syncVideo);
    return () => reducedMotion.removeEventListener("change", syncVideo);
  }, [src]);

  return (
    <video
      ref={videoRef}
      autoPlay
      muted
      loop
      playsInline
      disablePictureInPicture
      tabIndex={-1}
      onPlaying={() => setPlaying(true)}
      onEmptied={() => setPlaying(false)}
      onError={() => setPlaying(false)}
      className="size-full object-cover transition-opacity duration-500 motion-reduce:hidden"
      style={{ opacity: playing ? opacity : 0 }}
    />
  );
}
