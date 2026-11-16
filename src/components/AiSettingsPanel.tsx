/**
 * AI 设置面板：填 key / 端点 / 模型，并当场测一次。
 *
 * 为什么需要：AI key 如果只能靠构建期注入，换一次就得重新打包（CI 要十几分钟）。
 * 放在本机后，换 key、试不同模型都不用重新构建。
 *
 * 安全边界（如实说明，别夸大）：
 *   - key 存在本机 KV（utils/storage.ts，底层是 localStorage），**未加密**
 *   - 不上传任何地方；唯一的目的是你自己填的那个模型端点
 *   - 所以它防的是"别处泄露"，防不住"拿到手机的人"
 */
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Button, Card } from './ui';
import { palette, radius, spacing, typography } from '../constants/theme';
import {
  DEFAULT_AI_CHAT_URL,
  DEFAULT_AI_MODEL,
  readAiConfig,
  setStoredAiEndpoint,
  setStoredAiKey,
} from '../services/ai/config';
import { aiChat } from '../services/ai/client';
import { resolveAiRoute } from '../services/ai/route';

type TestState = { kind: 'idle' } | { kind: 'running' } | { kind: 'ok'; ms: number } | { kind: 'fail'; message: string };

export default function AiSettingsPanel({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const initial = readAiConfig();
  const [apiKey, setApiKey] = useState(initial.apiKey);
  const [chatUrl, setChatUrl] = useState(initial.chatUrl);
  const [model, setModel] = useState(initial.model);
  const [showAdvanced, setShowAdvanced] = useState(initial.chatUrl !== DEFAULT_AI_CHAT_URL);
  const [test, setTest] = useState<TestState>({ kind: 'idle' });

  const save = useCallback(() => {
    setStoredAiKey(apiKey);
    setStoredAiEndpoint(chatUrl, model);
    onClose();
  }, [apiKey, chatUrl, model, onClose]);

  const runTest = useCallback(async () => {
    // 先落盘再测：aiChat 读的是已保存的配置
    setStoredAiKey(apiKey);
    setStoredAiEndpoint(chatUrl, model);
    setTest({ kind: 'running' });
    const startedAt = Date.now();
    const reply = await aiChat({
      system: '你是一个连接测试助手，只回四个字：连接正常。',
      userText: '请回复「连接正常」。',
      timeoutMs: 20_000,
    });
    if (reply.ok) {
      setTest({ kind: 'ok', ms: Date.now() - startedAt });
    } else {
      setTest({ kind: 'fail', message: reply.error });
    }
  }, [apiKey, chatUrl, model]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <View style={styles.sheet} onStartShouldSetResponder={() => true}>
          <View style={styles.head}>
            <Text style={styles.title}>AI 设置</Text>
            <Pressable onPress={onClose} hitSlop={12}>
              <Text style={styles.close}>关闭</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {(() => {
              const route = resolveAiRoute({ apiKey, proxyUrl: initial.proxyUrl });
              const text =
                route === 'direct'
                  ? '当前：使用你自己填的 key，直连模型（不经过任何服务器）'
                  : route === 'proxy'
                    ? '当前：使用共享服务（key 在服务器上，手机不保存）。想用自己的 key 就在下面填，填了就直连。'
                    : '当前：未配置。填 key 后「看画面」可用；不填则只能出音频轨报告。';
              const color = route === 'none' ? palette.amber : palette.textDim;
              return <Text style={[styles.hint, { color, marginTop: 0 }]}>{text}</Text>;
            })()}

            <Text style={styles.label}>API Key</Text>
            <TextInput
              value={apiKey}
              onChangeText={setApiKey}
              placeholder="sk-..."
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
            />
            <Text style={styles.hint}>
              只存在这台手机上，不会上传给我们。没有 key 时「看画面」不可用，其余功能正常。
            </Text>

            <Text style={styles.label}>模型</Text>
            <TextInput
              value={model}
              onChangeText={setModel}
              placeholder={DEFAULT_AI_MODEL}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <Text style={styles.hint}>
              必须是能读图的视觉模型（纯文本模型收到图片会报错）。
            </Text>

            <Pressable onPress={() => setShowAdvanced((v) => !v)} hitSlop={8}>
              <Text style={styles.advanced}>{showAdvanced ? '收起高级设置 ▲' : '高级设置（端点）▼'}</Text>
            </Pressable>

            {showAdvanced ? (
              <>
                <Text style={styles.label}>请求地址</Text>
                <TextInput
                  value={chatUrl}
                  onChangeText={setChatUrl}
                  placeholder={DEFAULT_AI_CHAT_URL}
                  placeholderTextColor={palette.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                  multiline
                />
                <Text style={styles.hint}>
                  默认是阿里云百炼的 OpenAI 兼容端点。以后要挡 key，把这里换成你自己的转发地址即可。
                </Text>
              </>
            ) : null}

            <Card style={styles.testCard}>
              {test.kind === 'running' ? (
                <View style={styles.testRow}>
                  <ActivityIndicator size="small" color={palette.amber} />
                  <Text style={styles.testText}>正在测试…（最多 20 秒）</Text>
                </View>
              ) : test.kind === 'ok' ? (
                <Text style={[styles.testText, { color: palette.lime }]}>
                  连接正常，耗时 {(test.ms / 1000).toFixed(1)} 秒
                </Text>
              ) : test.kind === 'fail' ? (
                <Text style={[styles.testText, { color: palette.danger }]}>失败：{test.message}</Text>
              ) : (
                <Text style={styles.testText}>
                  保存前先测一次：确认 key、模型名、端点都对，免得录完像才发现看不了画面。
                </Text>
              )}
            </Card>

            <View style={styles.actions}>
              <Button label="保存" onPress={save} />
              <Button
                label={test.kind === 'running' ? '测试中…' : '测试连接'}
                variant="secondary"
                onPress={() => void runTest()}
              />
            </View>
          </ScrollView>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: palette.bgCard,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '86%',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(244,239,230,0.08)',
  },
  title: { ...typography.h2, color: palette.text },
  close: { ...typography.caption, color: palette.textDim },
  body: { padding: spacing.lg, gap: spacing.xs, paddingBottom: spacing.xxl },
  label: { ...typography.caption, color: palette.textDim, marginTop: spacing.md },
  input: {
    backgroundColor: 'rgba(244,239,230,0.06)',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: palette.text,
    fontSize: 14,
  },
  hint: { ...typography.caption, color: palette.textMuted, lineHeight: 16, marginTop: 4 },
  advanced: { ...typography.caption, color: palette.amber, marginTop: spacing.lg },
  testCard: { marginTop: spacing.lg },
  testRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  testText: { ...typography.caption, color: palette.textDim, lineHeight: 18 },
  actions: { marginTop: spacing.lg, gap: spacing.sm },
});
