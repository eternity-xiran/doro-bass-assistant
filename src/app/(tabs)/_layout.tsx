import { Tabs } from 'expo-router';
import { palette } from '../../constants/theme';
import { Icon, type IconName } from '../../components/icons';

function tabIcon(name: IconName) {
  return ({ color, focused }: { color: import('react-native').ColorValue; focused: boolean }) => (
    <Icon name={name} size={22} color={focused ? palette.amber : color} />
  );
}

export default function TabsLayout() {
  // 游客可直接使用（匿名优先），登录仅用于云端同步，因此这里不做强制分流
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.amber,
        tabBarInactiveTintColor: 'rgba(244,239,230,0.45)',
        tabBarStyle: {
          backgroundColor: '#131210',
          borderTopColor: 'rgba(244,239,230,0.08)',
          height: 62,
          paddingBottom: 8,
          paddingTop: 6,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
      }}
    >
      <Tabs.Screen name="index" options={{ title: '今日', tabBarIcon: tabIcon('home') }} />
      <Tabs.Screen name="courses" options={{ title: '课程', tabBarIcon: tabIcon('book') }} />
      <Tabs.Screen name="practice" options={{ title: '陪练', tabBarIcon: tabIcon('camera') }} />
      <Tabs.Screen name="coach" options={{ title: '教练', tabBarIcon: tabIcon('chat') }} />
      <Tabs.Screen name="profile" options={{ title: '我的', tabBarIcon: tabIcon('person') }} />
    </Tabs>
  );
}
