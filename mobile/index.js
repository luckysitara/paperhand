// Polyfills must load before anything that touches crypto or Buffer (web3.js, MWA).
import 'react-native-get-random-values';
import { Buffer } from 'buffer';
global.Buffer = global.Buffer || Buffer;

// eslint-disable-next-line import/first -- the polyfills above must run first
import 'expo-router/entry';
