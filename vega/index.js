// Entry point. The registration call is the one piece that differs from stock React
// Native, and it is unverified -- see README, "What is not verified".
import { AppRegistry } from 'react-native';
import App from './src/App.tsx';

AppRegistry.registerComponent('birrung', () => App);
