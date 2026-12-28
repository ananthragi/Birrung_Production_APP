/**
 * The sign-out confirmation, shown when Back is pressed during playback.
 *
 * Ported from res/layout/exit.xml and showLogoutPopup() in SignagePlayerActivity: a centred
 * white card, the question, Cancel and Yes side by side, and the build line underneath. Cancel
 * holds focus first, as `focusedByDefault` gives it on Android, so a stray Back followed by a
 * stray OK cannot sign a working screen out.
 *
 * Sizes are the layout's own dp values rather than sdp, because that layout uses dp: a 1080p
 * television reports the same 960x540dp on either platform, so the numbers carry across.
 *
 * VEGA DIVERGENCE: drawn as an absolutely positioned overlay rather than a Modal. The app owns
 * the whole screen, so a Modal's own window buys nothing here, and this keeps the dialog clear
 * of a platform component whose behaviour on this OS is one more thing to find out on a wall.
 *
 * VEGA DIVERGENCE: focus is placed with FocusManager rather than `hasTVPreferredFocus`. That
 * prop is deprecated and Apple-TV-only in this React Native, so it does nothing here -- and on
 * the device it did nothing visibly bad either: the dialog simply opened with Yes focused, so
 * one press of OK after a stray Back signed a working screen out. That is the exact accident
 * `focusedByDefault` on the Android Cancel button exists to prevent, and it is why this now
 * asks for focus explicitly and makes the card a focus root so the D-pad cannot wander onto
 * the content playing behind it.
 *
 * VEGA DIVERGENCE: that focus root has to be given back before the card is unmounted, which is
 * why both buttons go through dismiss() rather than calling the callback directly. A view the
 * native focus manager still holds as a root is not torn down with the rest of the tree: on the
 * device the white card stayed on the screen after the dialog closed -- blank, because its own
 * children had gone -- and then sat on top of whatever played next, including a full-screen
 * video. It is visible in the mounting counters as well: opening the dialog costs 19 mutations
 * and closing it refunded only 16, every cycle, and each cycle left one more card behind.
 */
import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, findNodeHandle } from 'react-native';
import { FocusManager } from '@amazon-devices/react-native-kepler';

/** btn_cancel_selector and btn_yes_selector: the same grey, the same orange on focus. */
const BUTTON = '#555555';
const BUTTON_FOCUSED = '#FF9800';

export interface LogoutDialogProps {
  readonly visible: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** The build line the Android dialog shows during testing. Omitted hides it, as there. */
  readonly versionInfo?: string;
}

export function LogoutDialog(props: LogoutDialogProps): React.JSX.Element | null {
  const cardRef = useRef<View | null>(null);
  const cancelRef = useRef<View | null>(null);
  // The tag the focus root was taken on. Kept separately from the ref because the ref is
  // already empty by the time an unmount cleanup runs, and the root still has to be returned.
  const rootTag = useRef<number | null>(null);

  /**
   * Hands the focus root back to the platform.
   *
   * Has to happen while the card is still mounted, so every path that closes the dialog goes
   * through here first. Safe to call more than once: the tag is dropped as it goes.
   */
  function releaseFocusRoot(): void {
    const tag = rootTag.current;
    if (tag === null) return;
    rootTag.current = null;
    try {
      FocusManager.setFocusRoot(tag, false);
    } catch (e) {
      console.log('[logout] could not release the focus root: ' + String(e));
    }
  }

  /** Closes the dialog: the root goes back first, then the caller's handler runs. */
  function dismiss(then: () => void): void {
    releaseFocusRoot();
    then();
  }

  useEffect(() => {
    if (!props.visible) return;
    // After the frame that mounts them, or there is no native view to hand focus to yet.
    const t = setTimeout(() => {
      try {
        const card = findNodeHandle(cardRef.current);
        if (card !== null) {
          FocusManager.setFocusRoot(card, true);
          rootTag.current = card;
        }
        const cancel = findNodeHandle(cancelRef.current);
        if (cancel !== null) FocusManager.focus(cancel);
      } catch (e) {
        // Worth knowing about, never worth failing over: the dialog is still usable, it just
        // opens with nothing focused rather than with Cancel focused.
        console.log('[logout] could not place focus: ' + String(e));
      }
    }, 0);
    // The backstop, for a close the buttons did not drive -- the parent hiding the dialog on
    // its own, or the screen going away underneath it. By then the card may already be gone,
    // so this cannot do the job dismiss() does; it keeps the platform from holding a tag that
    // no longer names anything.
    return () => {
      clearTimeout(t);
      releaseFocusRoot();
    };
  }, [props.visible]);

  if (!props.visible) return null;

  return (
    <View style={styles.backdrop}>
      <View style={styles.card} ref={cardRef}>
        <Text style={styles.title}>Are you sure you want to Logout?</Text>

        <View style={styles.row}>
          <DialogButton
            label="Cancel"
            onPress={() => dismiss(props.onCancel)}
            style={styles.cancel}
            viewRef={cancelRef}
          />
          <DialogButton label="Yes" onPress={() => dismiss(props.onConfirm)} />
        </View>

        {props.versionInfo !== undefined && props.versionInfo !== '' && (
          <Text style={styles.versionInfo}>{props.versionInfo}</Text>
        )}
      </View>
    </View>
  );
}

/**
 * One dialog button.
 *
 * Focus is tracked here rather than read from Pressable's style callback: `focused` is not in
 * the callback's type on this React Native, and onFocus/onBlur say the same thing without
 * reaching past the types to a property that may or may not be there.
 */
function DialogButton(props: {
  label: string;
  onPress: () => void;
  style?: object;
  viewRef?: React.Ref<View>;
}): React.JSX.Element {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      ref={props.viewRef}
      focusable
      style={[styles.button, props.style, focused && styles.buttonFocused]}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={props.onPress}>
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // CardView: 10dp corners, 3sdp elevation, a 20dp inner padding on the column.
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 20,
    alignItems: 'center',
    elevation: 6,
    shadowColor: '#000000',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  title: { fontSize: 18, color: '#000000', textAlign: 'center', marginBottom: 20 },
  row: { flexDirection: 'row', alignItems: 'center' },
  // 120dp x 45dp, 6dp corners, 20dp between them.
  button: {
    width: 120,
    height: 45,
    borderRadius: 6,
    backgroundColor: BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancel: { marginEnd: 20 },
  buttonFocused: { backgroundColor: BUTTON_FOCUSED },
  buttonText: { color: '#FFFFFF', fontSize: 16 },
  versionInfo: { marginTop: 14, fontSize: 10, color: '#9E9E9E', textAlign: 'center' },
});
