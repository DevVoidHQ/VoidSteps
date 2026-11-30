import { useEffect, useRef } from "react";
import { useData } from "@/contexts/DataContext";
import { useFocusAudioOn, useFocusTrack, useFocusVolume } from "@/lib/preferences";
import { useFocusMedia } from "@/lib/focus-media";
import { CUSTOM_TRACK_ID, findBundledTrack, shouldPlayFocusAudio } from "@/lib/focus-tracks";
import { useFocusFullscreen } from "@/lib/focus-mode";

/**
 * The focus music, mounted once for the whole app rather than inside a page's
 * layout. Every page builds its own layout, so an <audio> living there was torn
 * down and restarted from the top on every navigation. Here it keeps playing
 * while you move around. It plays while a timer runs or focus mode is open.
 */
export default function FocusAudioPlayer() {
  const { runningTimerStepIds } = useData();
  const fullscreen = useFocusFullscreen();
  const audioOn = useFocusAudioOn();
  const volume = useFocusVolume();
  const trackId = useFocusTrack();
  const { url: customAudioUrl } = useFocusMedia("audio");
  const bundledTrack = findBundledTrack(trackId);
  // A bundled track plays from public/; "custom" plays the user's own file.
  const audioUrl = trackId === CUSTOM_TRACK_ID ? customAudioUrl : (bundledTrack?.src ?? null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const audioShouldPlay = shouldPlayFocusAudio({
    audioOn,
    hasTrack: !!audioUrl,
    fullscreen,
    timerRunning: runningTimerStepIds.length > 0,
  });

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = volume;
    if (audioShouldPlay) {
      // Autoplay can still be refused; never let the rejected promise surface.
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [audioShouldPlay, volume, audioUrl]);

  return audioUrl ? <audio ref={audioRef} src={audioUrl} loop /> : null;
}
