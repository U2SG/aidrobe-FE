import { useFocusEffect } from '@react-navigation/native';
import { useCallback } from 'react';
import { AppState } from 'react-native';

// Another device may record a wear while this tab or the whole app is hidden.
export function useWearReadOnFocus(refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>, readKey: string | null) {
  useFocusEffect(useCallback(() => {
    if (!readKey) return;
    const refresh = () => { void refetch({ cancelRefetch: false }); };
    refresh();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') refresh(); });
    return () => subscription.remove();
  }, [readKey, refetch]));
}
