import React, { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import LoadingScreen from '../components/ui/LoadingScreen';

interface SplashProps {
  onComplete: () => void;
}

/**
 * Start-up splash. It no longer checks or asks for device permissions: the app never stops at
 * start for them. After sign-in App.tsx may offer the optional setup (PermissionsPrimer), and
 * every feature asks for what it needs when it is used (ensurePermission).
 */
const Splash: React.FC<SplashProps> = ({ onComplete }) => {
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const isNative = Capacitor.isNativePlatform();

  useEffect(() => {
    // Web: nothing to wait for (App.tsx renders its own loading visual).
    if (!isNative) {
      onCompleteRef.current();
      return;
    }
    // Native: let the brand splash play briefly.
    const timer = setTimeout(() => { onCompleteRef.current(); }, 1800);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!isNative) return null;

  return (
    <LoadingScreen
      message="Initializing system..."
      fullScreen={true}
    />
  );
};

export default Splash;
