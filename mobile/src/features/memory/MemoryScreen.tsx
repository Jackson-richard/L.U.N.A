import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, Share, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import type {
  AuthSession,
  MemoryCategory,
  MemoryCategoryId,
  MemoryCategorySummary,
  MemoryItem,
} from '@/core/types';
import {
  EmptyStateCard,
  GlowButton,
  Palette,
  Radii,
  ScreenContainer,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
} from '@/design';
import { authService } from '@/engines/auth/authService';
import { memoryEngine } from '@/engines/memory/memoryEngine';
import { AccountAuthCard } from '@/features/auth/AccountAuthCard';

const ALL_CATEGORIES: readonly MemoryCategory[] = [
  'PREFERENCE',
  'GOAL',
  'PROCEDURAL',
  'INSTRUCTION',
  'RELATIONSHIP',
  'SEMANTIC',
  'EPISODIC',
];

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  PREFERENCE: 'Preference',
  GOAL: 'Goal',
  PROCEDURAL: 'Habit / Routine',
  INSTRUCTION: 'Instruction',
  RELATIONSHIP: 'People',
  SEMANTIC: 'Fact',
  EPISODIC: 'Conversation',
};

const SUMMARY_ICONS: Record<MemoryCategoryId, keyof typeof Ionicons.glyphMap> = {
  preferences: 'options-outline',
  goals: 'compass-outline',
  habits: 'repeat-outline',
  important_info: 'bookmark-outline',
  conversation_memories: 'chatbubbles-outline',
};

export function MemoryScreen() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [categories, setCategories] = useState<MemoryCategorySummary[]>([]);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategory | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInfo, setSearchInfo] = useState<string | null>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Add memory composer
  const [showAddForm, setShowAddForm] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('PREFERENCE');
  const [newPinned, setNewPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Edit memory state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const refreshAll = useCallback(async () => {
    try {
      const [activeSession, items, summaries, pending] = await Promise.all([
        authService.getSession(),
        memoryEngine.listMemories({ status: 'active' }),
        memoryEngine.getCategorySummaries(),
        memoryEngine.getPendingSyncCount(),
      ]);
      setSession(activeSession);
      setMemories(items);
      setCategories(summaries);
      setPendingSyncCount(pending);
    } catch {
      // keep existing UI state if refresh fails transiently
    }
  }, []);

  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      try {
        const [activeSession, items, summaries, pending] = await Promise.all([
          authService.getSession(),
          memoryEngine.listMemories({ status: 'active' }),
          memoryEngine.getCategorySummaries(),
          memoryEngine.getPendingSyncCount(),
        ]);
        if (!active) return;
        setSession(activeSession);
        setMemories(items);
        setCategories(summaries);
        setPendingSyncCount(pending);
      } catch {
        // keep initial state
      }
    };
    void loadInitial();
    const unsubAuth = authService.subscribe(() => {
      void refreshAll();
    });
    const unsubMem = memoryEngine.subscribe(() => {
      void refreshAll();
    });
    return () => {
      active = false;
      unsubAuth();
      unsubMem();
    };
  }, [refreshAll]);

  const handleSearch = async () => {
    setErrorMessage(null);
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchInfo(null);
      await refreshAll();
      return;
    }
    try {
      const cats = selectedCategory === 'ALL' ? undefined : [selectedCategory];
      const res = await memoryEngine.search(trimmed, cats, 20);
      setMemories(res.results.map((r) => r.memory));
      setSearchInfo(
        `${res.results.length} match${res.results.length === 1 ? '' : 'es'} (${
          res.usedVectorSearch ? 'pgvector semantic search' : 'local SQLite search'
        })`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Search failed.');
    }
  };

  const handleCreateMemory = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (newContent.trim().length < 3) {
      setErrorMessage('Enter at least 3 characters to save a memory.');
      return;
    }
    setSaving(true);
    try {
      const res = await memoryEngine.remember({
        content: newContent.trim(),
        category: newCategory,
        pinned: newPinned,
        sourceType: 'explicit',
        explicitConfirmed: true,
      });
      setNewContent('');
      setNewPinned(false);
      setShowAddForm(false);
      setStatusMessage(
        res.synced ? 'Saved & synced to Supabase pgvector.' : 'Saved to offline cache (queued for sync).',
      );
      await refreshAll();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save memory.');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (item: MemoryItem) => {
    setErrorMessage(null);
    await memoryEngine.updateMemory(item.id, { pinned: !item.pinned });
    await refreshAll();
  };

  const handleSaveEdit = async (item: MemoryItem) => {
    if (editDraft.trim().length < 3) {
      setErrorMessage('Edited memory cannot be shorter than 3 characters.');
      return;
    }
    try {
      await memoryEngine.updateMemory(item.id, { content: editDraft.trim() });
      setEditingId(null);
      setEditDraft('');
      await refreshAll();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleForget = (item: MemoryItem) => {
    Alert.alert('Forget Memory', `Remove "${item.title}" permanently from your Memory Vault?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: () => {
          void memoryEngine.forgetMemory(item.id).then(refreshAll);
        },
      },
    ]);
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setErrorMessage(null);
    setStatusMessage(null);
    const res = await memoryEngine.syncNow();
    setSyncing(false);
    if (res.error) {
      setErrorMessage(res.error);
    } else {
      setStatusMessage('Memory Vault synced with Supabase.');
    }
    await refreshAll();
  };

  const handleExport = async () => {
    try {
      const json = await memoryEngine.exportMemoriesJson();
      await Share.share({
        title: 'L.U.N.A. Memory Vault Export',
        message: json,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const visibleMemories = useMemo(() => {
    if (selectedCategory === 'ALL') return memories;
    return memories.filter((m) => m.category === selectedCategory);
  }, [memories, selectedCategory]);

  const pinnedCount = useMemo(() => memories.filter((m) => m.pinned).length, [memories]);

  return (
    <ScreenContainer>
      <View style={styles.headerRow}>
        <View style={styles.titleBlock}>
          <Text style={Typography.h1}>Memory</Text>
          <Text style={Typography.bodySmall}>
            {session
              ? `Synced · ${session.email ?? session.userId}${
                  pendingSyncCount > 0 ? ` (${pendingSyncCount} pending)` : ''
                }`
              : 'Stored on-device · Sign in to sync'}
          </Text>
        </View>
        {session ? (
          <View style={styles.rowGap}>
            <Pressable onPress={handleSyncNow} disabled={syncing} style={styles.smallBtn}>
              <Text style={styles.smallBtnText}>{syncing ? 'Syncing...' : 'Sync'}</Text>
            </Pressable>
            <Pressable onPress={handleExport} style={styles.smallBtn}>
              <Text style={styles.smallBtnText}>Export</Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {!session ? (
        <AccountAuthCard
          compact
          onAuthChanged={() => {
            void refreshAll();
          }}
        />
      ) : null}

      {statusMessage ? <Text style={styles.statusText}>{statusMessage}</Text> : null}
      {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}

      {/* Stats Summary */}
      <View style={styles.statsRow}>
        <SurfaceCard style={styles.statCard}>
          <Text style={styles.statNum}>{memories.length}</Text>
          <Text style={Typography.caption}>MEMORIES</Text>
        </SurfaceCard>
        <SurfaceCard style={styles.statCard}>
          <Text style={styles.statNum}>{pinnedCount}</Text>
          <Text style={Typography.caption}>PINNED</Text>
        </SurfaceCard>
        <SurfaceCard style={styles.statCard}>
          <Text style={styles.statNum}>{pendingSyncCount}</Text>
          <Text style={Typography.caption}>QUEUED</Text>
        </SurfaceCard>
      </View>

      {/* Search & Add Controls */}
      <SurfaceCard style={styles.card}>
        <View style={styles.rowGap}>
          <TextInput
            value={searchQuery}
            onChangeText={(txt) => {
              setSearchQuery(txt);
              if (!txt.trim()) {
                setSearchInfo(null);
                void refreshAll();
              }
            }}
            onSubmitEditing={handleSearch}
            placeholder="Search memories semantically..."
            placeholderTextColor={Palette.textMuted}
            style={[styles.input, styles.flexOne]}
            testID="memory-search-input"
          />
          <Pressable onPress={handleSearch} style={styles.iconBtn} testID="memory-search-btn">
            <Ionicons name="search" size={18} color={Palette.textPrimary} />
          </Pressable>
          <Pressable
            onPress={() => setShowAddForm((prev) => !prev)}
            style={[styles.iconBtn, showAddForm && styles.iconBtnActive]}
            testID="memory-add-toggle">
            <Ionicons name={showAddForm ? 'close' : 'add'} size={20} color={Palette.textPrimary} />
          </Pressable>
        </View>

        {searchInfo ? <Text style={Typography.caption}>{searchInfo}</Text> : null}

        {showAddForm ? (
          <View style={styles.addForm}>
            <Text style={Typography.caption}>SAVE NEW MEMORY</Text>
            <TextInput
              value={newContent}
              onChangeText={setNewContent}
              placeholder="e.g., I prefer morning briefings at 7:30 AM and concise answers."
              placeholderTextColor={Palette.textMuted}
              multiline
              style={[styles.input, styles.multilineInput]}
              testID="memory-add-input"
            />
            <View style={styles.chipRow}>
              {ALL_CATEGORIES.map((cat) => (
                <Pressable
                  key={cat}
                  onPress={() => setNewCategory(cat)}
                  style={[styles.chip, newCategory === cat && styles.chipSelected]}>
                  <Text style={[styles.chipText, newCategory === cat && styles.chipTextSelected]}>
                    {CATEGORY_LABELS[cat]}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.rowBetween}>
              <Text style={Typography.bodySmall}>Pin memory (prioritize in L.U.N.A. context)</Text>
              <Switch
                value={newPinned}
                onValueChange={setNewPinned}
                trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
                thumbColor={Palette.textPrimary}
              />
            </View>
            <GlowButton
              label={saving ? 'Saving...' : 'Save to Memory Vault'}
              onPress={handleCreateMemory}
              disabled={saving}
            />
          </View>
        ) : null}

        {/* Category Filter Pills */}
        <View style={styles.chipRow}>
          <Pressable
            onPress={() => setSelectedCategory('ALL')}
            style={[styles.chip, selectedCategory === 'ALL' && styles.chipSelected]}>
            <Text style={[styles.chipText, selectedCategory === 'ALL' && styles.chipTextSelected]}>
              All ({memories.length})
            </Text>
          </Pressable>
          {ALL_CATEGORIES.map((cat) => (
            <Pressable
              key={cat}
              onPress={() => setSelectedCategory(cat)}
              style={[styles.chip, selectedCategory === cat && styles.chipSelected]}>
              <Text style={[styles.chipText, selectedCategory === cat && styles.chipTextSelected]}>
                {CATEGORY_LABELS[cat]}
              </Text>
            </Pressable>
          ))}
        </View>
      </SurfaceCard>

      {/* Memory Cards */}
      {visibleMemories.length > 0 ? (
        <View style={styles.memoryList}>
          {visibleMemories.map((item) => (
            <SurfaceCard
              key={item.id}
              variant={item.pinned ? 'accentViolet' : 'default'}
              style={styles.memoryCard}>
              <View style={styles.rowBetween}>
                <View style={styles.rowGap}>
                  <StatusBadge label={CATEGORY_LABELS[item.category]} tone="violet" />
                  {item.pinned ? <StatusBadge label="Pinned" tone="blue" /> : null}
                  {item.syncState !== 'synced' ? (
                    <StatusBadge label="Queued" tone="neutral" />
                  ) : null}
                </View>
                <View style={styles.rowGap}>
                  <Pressable onPress={() => handleTogglePin(item)} style={styles.actionIcon}>
                    <Ionicons
                      name={item.pinned ? 'bookmark' : 'bookmark-outline'}
                      size={17}
                      color={item.pinned ? Palette.lunarVioletBright : Palette.textMuted}
                    />
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setEditingId(editingId === item.id ? null : item.id);
                      setEditDraft(item.content);
                    }}
                    style={styles.actionIcon}>
                    <Ionicons name="create-outline" size={17} color={Palette.textSecondary} />
                  </Pressable>
                  <Pressable onPress={() => handleForget(item)} style={styles.actionIcon}>
                    <Ionicons name="trash-outline" size={17} color="#FB7185" />
                  </Pressable>
                </View>
              </View>

              <Text style={Typography.h3}>{item.title}</Text>
              {editingId === item.id ? (
                <View style={styles.addForm}>
                  <TextInput
                    value={editDraft}
                    onChangeText={setEditDraft}
                    multiline
                    style={[styles.input, styles.multilineInput]}
                  />
                  <View style={styles.rowGap}>
                    <GlowButton
                      label="Save Edit"
                      onPress={() => handleSaveEdit(item)}
                      style={styles.flexOne}
                    />
                    <Pressable onPress={() => setEditingId(null)} style={styles.smallBtn}>
                      <Text style={styles.smallBtnText}>Cancel</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Text style={Typography.body}>{item.content}</Text>
              )}

              <View style={styles.metaRow}>
                <Text style={Typography.caption}>
                  Source: {item.sourceType} · Confidence {Math.round(item.confidence * 100)}%
                </Text>
                <Text style={Typography.caption}>Used {item.accessCount}x</Text>
              </View>
            </SurfaceCard>
          ))}
        </View>
      ) : (
        <View style={styles.categoryList}>
          {categories.map((category) => (
            <View key={category.id} style={styles.categorySection}>
              <View style={styles.categoryHeader}>
                <Text style={Typography.h2}>{category.title}</Text>
                <Text style={Typography.caption}>{category.futureSource}</Text>
              </View>
              <EmptyStateCard
                icon={
                  <Ionicons
                    name={SUMMARY_ICONS[category.id]}
                    size={22}
                    color={Palette.lunarVioletBright}
                  />
                }
                badgeLabel={`${category.itemCount} stored`}
                title={`No ${category.title.toLowerCase()} stored`}
                description={category.subtitle}
              />
            </View>
          ))}
        </View>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  titleBlock: {
    gap: 2,
  },
  card: {
    gap: Spacing.sm,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  flexCopy: {
    flex: 1,
    gap: 2,
  },
  flexOne: {
    flex: 1,
  },
  authForm: {
    gap: Spacing.xs,
    paddingTop: Spacing.xs,
  },
  input: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 10,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    color: Palette.textPrimary,
    fontSize: 14,
  },
  multilineInput: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: {
    borderColor: Palette.lunarViolet,
    backgroundColor: Palette.lunarVioletSoft,
  },
  smallBtn: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  smallBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textPrimary,
  },
  addForm: {
    gap: Spacing.xs,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
  },
  statsRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  statCard: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  statNum: {
    fontSize: 20,
    fontWeight: '700',
    color: Palette.textPrimary,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  chipSelected: {
    backgroundColor: Palette.lunarVioletSoft,
    borderColor: Palette.lunarViolet,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  chipTextSelected: {
    color: Palette.textPrimary,
  },
  memoryList: {
    gap: Spacing.sm,
  },
  memoryCard: {
    gap: Spacing.xs,
  },
  actionIcon: {
    padding: 4,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
  },
  categoryList: {
    gap: Spacing.lg,
  },
  categorySection: {
    gap: Spacing.xs,
  },
  categoryHeader: {
    gap: 2,
  },
  statusText: {
    fontSize: 12,
    color: Palette.electricBlueBright,
  },
  errorText: {
    fontSize: 12,
    color: '#FB7185',
  },
});
