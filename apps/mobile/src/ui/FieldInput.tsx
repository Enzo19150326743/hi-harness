import { BottomSheetTextInput, useBottomSheetInternal } from '@gorhom/bottom-sheet';
import { Platform, TextInput, type TextInputProps } from 'react-native';

export function FieldInput(props: TextInputProps) {
  // Shared fields are also used outside sheets, where the optional context is null.
  const sheet = useBottomSheetInternal(true);
  const Input = Platform.OS === 'ios' && sheet ? BottomSheetTextInput : TextInput;
  return <Input {...props} />;
}
