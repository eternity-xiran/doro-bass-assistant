import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import SafeView from '../components/SafeView';
import { Card } from '../components/ui';
import { Icon } from '../components/icons';
import { palette, radius, spacing, typography } from '../constants/theme';

type DocKey = 'privacy' | 'terms';

interface Section {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
}

const PRIVACY: Section[] = [
  {
    heading: '一、这份说明管什么',
    paragraphs: [
      '《贝斯 AI 教练》是一款在本机完成练习判定与节奏陪练的工具。本说明说明我们收集什么、为什么收集、存在哪里，以及你可以怎样删除它们。',
    ],
  },
  {
    heading: '二、我们不登录也能用',
    paragraphs: [
      '不注册账号也能完成全部练习。此时练习记录、问答历史、课程进度只保存在本手机的应用数据库内，不会上传到任何服务器。',
      '如果你之后注册并登录，本机已有的游客记录会归入你的账号，之后可在其他设备通过登录找回。',
    ],
  },
  {
    heading: '三、登录后会收集什么',
    bullets: [
      '账号信息：邮箱地址、你填写的昵称、加密后的密码。密码由云端认证服务存储，我们看不到明文。',
      '练习记录：课程名、目标速度、练习时长、音准与节奏评分、逐音符判定结果、姿势提示记录。',
      '问答历史：你在「问教练」里发送的文字，以及你主动附上的图片链接。',
      '练习进度：每节课的最好成绩与掌握状态。',
    ],
  },
  {
    heading: '四、麦克风与摄像头',
    bullets: [
      '麦克风：只在练习与调音时开启。音频在手机端实时分析基频，用于判断音准；音频不上传、不落地成完整录音文件。',
      '摄像头：只在你授权并开启「AI 看手型」时使用。平时只在手机端做画面比对（判断手机有没有被挪动），不联网。',
      '抓拍帧：当实时判定发现音准问题、需要 AI 复核手型时，才会抓取一帧并上传，用于生成复盘缩略图与手型建议。',
    ],
  },
  {
    heading: '五、数据存在哪里',
    paragraphs: [
      '本机数据存放在应用私有数据库，其他应用无法读取。',
      '登录后的记录存放在云端数据库，并按账号隔离：每条云端记录都绑定你的用户 ID，数据库的访问策略只允许本人读写。抓拍帧存放在云端对象存储中，只有持有链接的人能看到对应图片。',
    ],
  },
  {
    heading: '六、AI 功能会发送什么',
    paragraphs: [
      '「问教练」与「AI 看手型」由云端 AI 模型服务完成。发送的内容仅限你输入的文字、你选择的图片，以及当次练习的少量数值指标（如音准偏差、漏音位置）。我们不会把账号密码、邮箱或整段录音发送给模型。',
      'AI 的回答是根据练习数据给出的参考建议，不构成专业教学或医疗意见。',
    ],
  },
  {
    heading: '七、我们不做什么',
    bullets: [
      '不把练习数据卖给任何第三方。',
      '不在后台偷偷录音或录像。',
      '不读取你的通讯录、短信、位置与相册（相册仅在你主动选图时读取你选中的那一张）。',
    ],
  },
  {
    heading: '八、你的权利',
    bullets: [
      '查看与导出：练习记录、问答历史在 App 内直接可见。',
      '删除数据：在「我的 → 删除我的数据」可以一次清空本机与云端的练习记录、问答历史、抓拍帧与课程进度，账号本身保留。',
      '注销账号：如需彻底注销账号，请通过下方邮箱联系我们处理。',
    ],
  },
  {
    heading: '九、未成年人',
    paragraphs: ['如果你未满 14 周岁，请在监护人同意并陪同下使用本应用。'],
  },
  {
    heading: '十、联系我们',
    paragraphs: ['对本说明有疑问，或需要行使上述权利，可发邮件至 support@basscoach.app，我们会在 15 个工作日内答复。'],
  },
];

const TERMS: Section[] = [
  {
    heading: '一、服务内容',
    paragraphs: [
      '本应用提供贝斯练习的节奏陪练、音准检测、课程进度与 AI 问答。你可以不注册直接使用本机模式，也可以注册账号以同步记录。',
    ],
  },
  {
    heading: '二、账号',
    bullets: [
      '请使用你能正常收信的邮箱注册，并妥善保管密码。',
      '账号仅限本人使用，因你保管不善导致的损失由你自行承担。',
      '如发现账号被盗用，请尽快修改密码并联系我们。',
    ],
  },
  {
    heading: '三、使用规范',
    bullets: [
      '不得利用本应用上传违法、侵权或令人不适的内容。',
      '不得通过自动化手段批量请求 AI 服务或干扰服务正常运行。',
      '不得反向工程、破解或试图绕过账号与数据隔离机制。',
    ],
  },
  {
    heading: '四、评分与建议的性质',
    paragraphs: [
      '音准、节奏与姿势评分来自手机麦克风与摄像头的信号分析，受设备频响、环境噪声与演奏姿势影响，存在误差。AI 建议同样是参考性的。',
      '评分不构成对你的演奏水平的最终评价，也不构成专业教学、医疗或康复建议。练习时请量力而行，如有身体不适请停止并咨询专业人士。',
    ],
  },
  {
    heading: '五、费用',
    paragraphs: ['当前版本的功能可免费使用。若未来推出付费功能，会在购买前明确告知价格与内容，不会自动扣费。'],
  },
  {
    heading: '六、服务变更与中断',
    paragraphs: [
      '我们可能因功能迭代或维护而调整服务。涉及你数据的重大变更会提前在应用内说明。因不可抗力或第三方服务故障导致的中断，我们会尽力恢复但不承担由此产生的间接损失。',
    ],
  },
  {
    heading: '七、数据与删除',
    paragraphs: [
      '你随时可以在「我的 → 删除我的数据」清空本机与云端的练习记录、问答历史、抓拍帧与课程进度，账号保留、可继续使用。删除后数据不可恢复，请谨慎操作。',
    ],
  },
  {
    heading: '八、协议更新',
    paragraphs: ['本协议如有更新，会在应用内展示新版本；继续使用即视为接受更新后的内容。'],
  },
  {
    heading: '九、联系我们',
    paragraphs: ['对协议有疑问，可发邮件至 support@basscoach.app。'],
  },
];

const META: Record<DocKey, { title: string; subtitle: string; sections: Section[] }> = {
  privacy: { title: '隐私政策', subtitle: '最后更新：2026 年 10 月', sections: PRIVACY },
  terms: { title: '用户协议', subtitle: '最后更新：2026 年 10 月', sections: TERMS },
};

export default function LegalScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ doc?: string }>();
  const key: DocKey = params.doc === 'terms' ? 'terms' : 'privacy';
  const meta = useMemo(() => META[key], [key]);

  return (
    <SafeView edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/profile'))}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          hitSlop={10}
        >
          <Icon name="back" size={20} color={palette.text} />
        </Pressable>
        <Text style={styles.headerTitle}>{meta.title}</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.updated}>{meta.subtitle}</Text>
        {meta.sections.map((section) => (
          <Card key={section.heading} style={styles.card}>
            <Text style={styles.heading}>{section.heading}</Text>
            {section.paragraphs?.map((p, i) => (
              <Text key={`p-${i}`} style={styles.paragraph}>
                {p}
              </Text>
            ))}
            {section.bullets?.map((b, i) => (
              <View key={`b-${i}`} style={styles.bulletRow}>
                <Text style={styles.bulletDot}>·</Text>
                <Text style={styles.bulletText}>{b}</Text>
              </View>
            ))}
          </Card>
        ))}
        <Text style={styles.footer}>本页内容仅适用于《贝斯 AI 教练》。</Text>
      </ScrollView>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(244,239,230,0.06)',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(244,239,230,0.06)',
  },
  pressed: { opacity: 0.7 },
  headerTitle: { ...typography.subtitle, color: palette.text, fontSize: 17 },
  scroll: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl * 2 },
  updated: { ...typography.caption, color: palette.textMuted, marginBottom: spacing.xs },
  card: { gap: spacing.sm },
  heading: { ...typography.subtitle, fontSize: 15, color: palette.amber },
  paragraph: { ...typography.body, fontSize: 13.5, lineHeight: 21.5, color: palette.text },
  bulletRow: { flexDirection: 'row', gap: 6 },
  bulletDot: { fontSize: 14, lineHeight: 21.5, color: palette.amber, fontWeight: '700' },
  bulletText: { ...typography.body, flex: 1, fontSize: 13.5, lineHeight: 21.5, color: palette.text },
  footer: { ...typography.caption, color: palette.textMuted, textAlign: 'center', marginTop: spacing.md },
});
