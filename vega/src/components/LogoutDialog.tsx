import * as React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

/**
 * The sign-out confirmation, shown when Back is pressed during playback.
 *
 * Wording and shape follow the Android dialog so a venue sees the same thing on either
 * platform -- including Cancel taking focus first, so that a stray Back press followed by
 * a stray OK does not sign a working screen out.
 */
export function LogoutDialog(props: {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal visible={props.visible} transparent animationType="fade" onRequestClose={props.onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Are you sure you want to Logout ?</Text>
          <View style={styles.row}>
            <Pressable
              style={({ focused }) => [styles.button, focused && styles.buttonFocused]}
              hasTVPreferredFocus
              onPress={props.onCancel}>
              <Text style={styles.buttonText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={({ focused }) => [styles.button, styles.confirm, focused && styles.buttonFocused]}
              onPress={props.onConfirm}>
              <Text style={styles.buttonText}>Yes</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 12, padding: 32, minWidth: 520 },
  title: { fontSize: 24, color: '#111111', textAlign: 'center', marginBottom: 28 },
  row: { flexDirection: 'row', justifyContent: 'center' },
  button: { paddingVertical: 12, paddingHorizontal: 36, borderRadius: 8, marginHorizontal: 10, backgroundColor: '#555555' },
  confirm: { backgroundColor: '#C62828' },
  buttonFocused: { borderWidth: 3, borderColor: '#FFFFFF' },
  buttonText: { color: '#FFFFFF', fontSize: 20 },
});
