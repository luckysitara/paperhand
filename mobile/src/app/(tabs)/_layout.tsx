import { Tabs } from 'expo-router';
import { Text, type ColorValue } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useSession } from '@/lib/session';
import { font, size } from '@/lib/theme';

type IconName = 'play' | 'positions' | 'ranks' | 'you';
function Icon({ name, color }: { name: IconName; color: ColorValue }) {
  const p = { stroke: color as string, strokeWidth: 1.8, fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24">
      {name === 'play' && (<><Circle cx={12} cy={12} r={8.5} {...p} /><Path d="M12 7v5l3 2" {...p} /></>)}
      {name === 'positions' && (<><Rect x={4} y={5} width={16} height={4} rx={1.5} {...p} /><Rect x={4} y={11} width={16} height={4} rx={1.5} {...p} /><Path d="M4 19h10" {...p} /></>)}
      {name === 'ranks' && <Path d="M5 20V12M12 20V5M19 20v-5" {...p} />}
      {name === 'you' && (<><Circle cx={12} cy={9} r={3.5} {...p} /><Path d="M5 20c1.2-3.5 4-5 7-5s5.8 1.5 7 5" {...p} /></>)}
    </Svg>
  );
}

export default function TabsLayout() {
  const { colors } = useSession();
  const tab = (name: IconName, title: string) => ({
    title,
    tabBarIcon: ({ color }: { color: ColorValue }) => <Icon name={name} color={color} />,
    tabBarLabel: ({ color }: { color: ColorValue }) => <Text style={{ color, fontFamily: font.medium, fontSize: size.xs }}>{title}</Text>,
  });
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line },
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="index" options={tab('play', 'Play')} />
      <Tabs.Screen name="positions" options={tab('positions', 'Positions')} />
      <Tabs.Screen name="leaderboard" options={tab('ranks', 'Ranks')} />
      <Tabs.Screen name="profile" options={tab('you', 'You')} />
    </Tabs>
  );
}
