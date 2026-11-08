import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import SafeView from '../../components/SafeView';
import { Icon } from '../../components/icons';
import { MarkdownText } from '../../components/MarkdownText';
import { QUICK_QUESTIONS } from '../../constants/course-data';
import { listChatMessages, saveChatMessage } from '../../services/local-store';
import { getCurrentUserId, pushChatMessage, requestCoachChat, requestCoachChatWithImage, uploadFrame } from '../../services/cloud';
import { subscribeScope } from '../../services/account-scope';
import { palette, radius, spacing, typography } from '../../constants/theme';
import type { ChatMessage } from '../../types/bass';

export default function CoachScreen() {
  const params = useLocalSearchParams<{ image?: string }>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const autoAsked = useRef(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const history = await listChatMessages(60);
      if (alive) setMessages(history);
    };
    void load();
    // 换账号后问答历史也要跟着换成该账号的
    const unsubscribe = subscribeScope(() => void load());
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  // 从陪练页带图跳转过来时，自动把照片挂到输入区
  useEffect(() => {
    if (params.image) setPendingImage(String(params.image));
  }, [params.image]);

  const send = useCallback(
    async (text: string, imageUrl?: string | null) => {
      const content = text.trim();
      if (!content && !imageUrl) return;
      if (sending) return;
      setSending(true);
      const now = Date.now();
      const userMsg: ChatMessage = {
        id: `cm_${now}_u`,
        role: 'user',
        content: content || '（发了一张练习照片）',
        imageUrl: imageUrl ?? null,
        createdAt: now,
      };
      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setPendingImage(null);
      await saveChatMessage(userMsg);

      try {
        let replyText: string | null = null;
        let remoteImage: string | null = null;
        if (imageUrl) {
          remoteImage = await uploadFrame(imageUrl, `chat_${now}`, 0);
        }
        if (remoteImage) {
          replyText = await requestCoachChatWithImage(content || '看看我这张练琴照片，手型和姿势有什么问题？', remoteImage);
        } else {
          const history = messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
          history.push({ role: 'user', content });
          replyText = await requestCoachChat(history);
        }

        const reply: ChatMessage = {
          id: `cm_${now + 1}_a`,
          role: 'assistant',
          content: replyText ?? '抱歉，我现在连不上教练大脑。检查一下网络再试一次，或者稍后重新发送。',
          imageUrl: null,
          createdAt: now + 1,
        };
        setMessages((prev) => [...prev, reply]);
        await saveChatMessage(reply);
        const uid = await getCurrentUserId();
        if (uid) {
          void pushChatMessage(userMsg, uid);
          void pushChatMessage(reply, uid);
        }
      } catch (e) {
        console.warn('[coach] 问答失败', e);
        const fallback: ChatMessage = {
          id: `cm_${now + 2}_a`,
          role: 'assistant',
          content: '刚才请求失败了，可以点右上角重试或换个问法。',
          imageUrl: null,
          createdAt: now + 2,
        };
        setMessages((prev) => [...prev, fallback]);
      } finally {
        setSending(false);
        setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);
      }
    },
    [messages, sending],
  );

  // 带图进入且尚未提问时，提示用户补一句问题（不自动发送，避免误触发上传）
  useEffect(() => {
    if (autoAsked.current) return;
    if (params.image) autoAsked.current = true;
  }, [params.image]);

  const pickPhoto = useCallback(async () => {
    try {
      const result = await ImagePicker.launchCameraAsync({ quality: 0.6 });
      if (!result.canceled && result.assets?.[0]?.uri) {
        setPendingImage(result.assets[0].uri);
      }
    } catch (e) {
      console.warn('[coach] 拍照取消或失败', e);
    }
  }, []);

  const pickFromAlbum = useCallback(async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6 });
      if (!result.canceled && result.assets?.[0]?.uri) {
        setPendingImage(result.assets[0].uri);
      }
    } catch (e) {
      console.warn('[coach] 选图失败', e);
    }
  }, []);

  const quickChips = useMemo(() => QUICK_QUESTIONS.slice(0, 5), []);

  return (
    <SafeView edges={['top']} style={{ flex: 1 }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90} style={{ flex: 1 }}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>问教练</Text>
            <Text style={styles.subTitle}>随时提问，也可以拍一张练琴照片让我看</Text>
          </View>
        </View>

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Icon name="chat" size={36} color="rgba(244,239,230,0.2)" />
              <Text style={styles.emptyText}>向 AI 贝斯教练提第一个问题吧</Text>
              <View style={styles.quickWrap}>
                {quickChips.map((q) => (
                  <Pressable key={q} onPress={() => void send(q)} style={({ pressed }) => [styles.chip, pressed && styles.pressed]}>
                    <Text style={styles.chipText}>{q}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          }
          renderItem={({ item }) => <Bubble message={item} />}
        />

        {pendingImage ? (
          <View style={styles.pendingBar}>
            <Image source={{ uri: pendingImage }} style={styles.pendingThumb} />
            <Text style={styles.pendingHint}>将随下一条消息发送</Text>
            <Pressable onPress={() => setPendingImage(null)} hitSlop={8}>
              <Icon name="close" size={18} color={palette.textDim} />
            </Pressable>
          </View>
        ) : null}

        <View style={styles.inputBar}>
          <Pressable onPress={pickPhoto} hitSlop={6} style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}>
            <Icon name="camera" size={22} color={palette.amber} />
          </Pressable>
          <Pressable onPress={pickFromAlbum} hitSlop={6} style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}>
            <Icon name="eye" size={22} color={palette.textDim} />
          </Pressable>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder={pendingImage ? '描述一下你想问什么…' : '比如：左手总是够不到 5 品怎么办'}
            placeholderTextColor="rgba(244,239,230,0.35)"
            style={styles.input}
            multiline
            maxLength={500}
            onSubmitEditing={() => void send(input, pendingImage)}
            returnKeyType="send"
          />
          <Pressable
            onPress={() => void send(input, pendingImage)}
            disabled={sending || (!input.trim() && !pendingImage)}
            style={({ pressed }) => [styles.sendBtn, pressed && styles.pressed, sending ? styles.sendDisabled : null]}
          >
            <Icon name="send" size={18} color="#17130A" />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeView>
  );
}

function Bubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  return (
    <View style={[styles.bubbleRow, isUser ? styles.bubbleRowRight : null]}>
      <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAi]}>
        {message.imageUrl ? (
          <Image source={{ uri: message.imageUrl }} style={styles.bubbleImage} resizeMode="cover" />
        ) : null}
        {isUser ? (
          // 用户不会手写 Markdown，保持纯文本
          <Text style={[styles.bubbleText, styles.bubbleTextUser]}>{message.content}</Text>
        ) : (
          // 教练回复常带列表、加粗与序号，按 Markdown 排版才读得下去
          <MarkdownText content={message.content} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm },
  title: { ...typography.h1, color: palette.text },
  subTitle: { ...typography.caption, color: palette.textDim, marginTop: 2 },
  listContent: { padding: spacing.lg, paddingTop: spacing.sm, gap: spacing.md, flexGrow: 1 },
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingBottom: 40 },
  emptyText: { ...typography.body, color: palette.textDim },
  quickWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'center', paddingHorizontal: spacing.md },
  chip: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.full, backgroundColor: 'rgba(240,168,49,0.12)', borderWidth: 1, borderColor: 'rgba(240,168,49,0.24)' },
  chipText: { fontSize: 13, color: palette.amber },
  pressed: { opacity: 0.75 },
  bubbleRow: { flexDirection: 'row' },
  bubbleRowRight: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '84%', borderRadius: radius.lg, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  bubbleAi: { backgroundColor: palette.bgCard, borderTopLeftRadius: 4, borderWidth: 1, borderColor: 'rgba(244,239,230,0.06)' },
  bubbleUser: { backgroundColor: palette.amber, borderTopRightRadius: 4 },
  bubbleImage: { width: 180, height: 180, borderRadius: radius.sm, marginBottom: spacing.sm },
  bubbleText: { fontSize: 14, lineHeight: 21, color: palette.text },
  bubbleTextUser: { color: '#17130A' },
  pendingBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, backgroundColor: 'rgba(244,239,230,0.05)' },
  pendingThumb: { width: 44, height: 44, borderRadius: radius.sm },
  pendingHint: { flex: 1, fontSize: 12, color: palette.textDim },
  inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md, borderTopWidth: 1, borderTopColor: 'rgba(244,239,230,0.08)', backgroundColor: '#131210' },
  iconBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minHeight: 40, maxHeight: 100, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: 9, fontSize: 14, color: palette.text, backgroundColor: 'rgba(244,239,230,0.06)', borderWidth: 1, borderColor: 'rgba(244,239,230,0.1)' },
  sendBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: palette.amber, alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { opacity: 0.4 },
});
