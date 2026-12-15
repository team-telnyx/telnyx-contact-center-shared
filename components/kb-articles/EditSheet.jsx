"use client";
import { scheduleLoad } from "../../lib/schedule-load.mjs";
import { useInputsChanged } from "../../hooks/use-inputs-changed";
import { useUiText } from "@/components/i18n/use-ui-text";


import React, { useEffect, useEffectEvent, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { IconEdit, IconPlus } from "@tabler/icons-react";
import { notify } from "@/components/ToastNotify";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatCustomDataText, parseCustomDataText } from "@/lib/custom-data-utils";

const STATUS_OPTIONS = [
  { value: "Draft", label: "Draft" },
  { value: "Published", label: "Published" },
  { value: "Archived", label: "Archived" },
];

export default function KbArticleEditSheet({
  open,
  onOpenChange,
  articleId,
  onSave,
}) {
  const tUi = useUiText();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [tags, setTags] = useState("");
  const [keywords, setKeywords] = useState("");
  const [authorName, setAuthorName] = useState("");
  const [status, setStatus] = useState("Draft");
  const [language, setLanguage] = useState("en");
  const [customDataText, setCustomDataText] = useState("{}");

  async function loadArticle() {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/admin/kb-articles/${encodeURIComponent(articleId)}`,
        {
          cache: "no-store",
        }
      );
      if (!res.ok) {
        throw new Error("Failed to load article");
      }
      const data = await res.json();
      const article = data;
      if (article) {
        setTitle(article.title || "");
        setSlug(article.slug || "");
        setSummary(article.summary || "");
        setContent(article.content || "");
        setCategory(article.category || "");
        setSubcategory(article.subcategory || "");
        setTags(Array.isArray(article.tags) ? article.tags.join(", ") : "");
        setKeywords(
          Array.isArray(article.keywords) ? article.keywords.join(", ") : ""
        );
        setAuthorName(article.author_name || "");
        setStatus(article.status || "Draft");
        setLanguage(article.language || "en");
        setCustomDataText(formatCustomDataText(article.custom_data));
      }
    } catch (error) {
      console.error("[KbArticleEditSheet] Load error:", error);
      notify({
        title: "Failed to load article",
        description: error.message,
        variant: "error",
      });
    } finally {
      setLoading(false);
    }
  }

  const onLoadArticleRequest = useEffectEvent(loadArticle);
  useEffect(() => scheduleLoad(() => {
    if (open) {
      if (articleId) {
        onLoadArticleRequest();
      } else {
        // Reset form for new article
        setTitle("");
        setSlug("");
        setSummary("");
        setContent("");
        setCategory("");
        setSubcategory("");
        setTags("");
        setKeywords("");
        setAuthorName("");
        setStatus("Draft");
        setLanguage("en");
        setCustomDataText("{}");
      }
    }
  }), [open, articleId]);

  // Auto-generate slug from title
  if (useInputsChanged([title, articleId])) {
    if (!articleId && title) {
      const generatedSlug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
      setSlug(generatedSlug);
    }
  }


  async function handleSave() {
    if (!title.trim()) {
      notify({
        title: "Validation error",
        description: "Title is required",
        variant: "error",
      });
      return;
    }

    if (!slug.trim()) {
      notify({
        title: "Validation error",
        description: "Slug is required",
        variant: "error",
      });
      return;
    }

    if (!content.trim()) {
      notify({
        title: "Validation error",
        description: "Content is required",
        variant: "error",
      });
      return;
    }

    if (!category.trim()) {
      notify({
        title: "Validation error",
        description: "Category is required",
        variant: "error",
      });
      return;
    }

    let customData;
    try {
      customData = parseCustomDataText(customDataText);
    } catch (err) {
      notify({
        title: "Validation error",
        description: err?.message || "Custom Data must be a valid JSON object",
        variant: "error",
      });
      return;
    }

    setSaving(true);
    try {
      // Parse tags and keywords from comma-separated strings
      const tagsArray = tags
        .split(",")
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      const keywordsArray = keywords
        .split(",")
        .map((k) => k.trim())
        .filter((k) => k.length > 0);

      const payload = {
        title: title.trim(),
        slug: slug.trim(),
        summary: summary.trim() || null,
        content: content.trim(),
        category: category.trim(),
        subcategory: subcategory.trim() || null,
        tags: tagsArray.length > 0 ? tagsArray : null,
        keywords: keywordsArray.length > 0 ? keywordsArray : null,
        authorName: authorName.trim() || null,
        status,
        language: language.trim() || "en",
        custom_data: customData,
      };

      const url = articleId
        ? `/api/admin/kb-articles/${encodeURIComponent(articleId)}`
        : "/api/admin/kb-articles";
      const method = articleId ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to save article");
      }

      notify({
        title: "Article saved",
        description: (articleId ? tUi("Article updated successfully") : tUi("Article created successfully")),
        variant: "success",
      });

      if (onSave) {
        onSave();
      }
      onOpenChange(false);
    } catch (error) {
      console.error("[KbArticleEditSheet] Save error:", error);
      notify({
        title: "Failed to save article",
        description: error.message,
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="end"
        className="w-full sm:max-w-2xl overflow-hidden flex flex-col p-0"
      >
        <SheetHeader className="px-6 py-4 border-b">
          <SheetTitle className="text-xl font-bold text-telnyx-green flex items-center gap-2">
            {articleId ? (
              <>
                <IconEdit className="size-5" />{tUi("Edit KB Article")}</>
            ) : (
              <>
                <IconPlus className="size-5" />{tUi("Create KB Article")}</>
            )}
          </SheetTitle>
        </SheetHeader>

        {/* Scrollable Content Section */}
        <div className="flex-1 overflow-y-auto">
          <Card className="mx-5 my-4">
            <CardContent className="p-6 space-y-4">
              {loading ? (
                <>
                  <div className="space-y-3">
                    <div className="grid gap-2">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-9 w-full" />
                    </div>
                    <div className="grid gap-2">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-9 w-full" />
                    </div>
                    <div className="grid gap-2">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-24 w-full" />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid gap-2">
                    <Label htmlFor="title">{tUi("Title *")}</Label>
                    <Input
                      id="title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder={tUi("e.g., How to reset your password")}
                    />
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="slug">{tUi("Slug *")}</Label>
                    <Input
                      id="slug"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                      placeholder={tUi("e.g., how-to-reset-password")}
                    />
                    <p className="text-xs text-muted-foreground">{tUi("URL-friendly identifier (auto-generated from title)")}</p>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="summary">{tUi("Summary")}</Label>
                    <Textarea
                      id="summary"
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder={tUi("Brief summary of the article")}
                      rows={3}
                    />
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="content">{tUi("Content *")}</Label>
                    <Textarea
                      id="content"
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      placeholder={tUi("Full article content (markdown or plain text)")}
                      rows={12}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label htmlFor="category">{tUi("Category *")}</Label>
                      <Input
                        id="category"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        placeholder={tUi("e.g., General, Technical, Billing")}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="subcategory">{tUi("Subcategory")}</Label>
                      <Input
                        id="subcategory"
                        value={subcategory}
                        onChange={(e) => setSubcategory(e.target.value)}
                        placeholder={tUi("Optional subcategory")}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label htmlFor="tags">{tUi("Tags")}</Label>
                      <Input
                        id="tags"
                        value={tags}
                        onChange={(e) => setTags(e.target.value)}
                        placeholder={tUi("Comma-separated tags")}
                      />
                      <p className="text-xs text-muted-foreground">{tUi("e.g., password, reset, account")}</p>
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="keywords">{tUi("Keywords")}</Label>
                      <Input
                        id="keywords"
                        value={keywords}
                        onChange={(e) => setKeywords(e.target.value)}
                        placeholder={tUi("Comma-separated keywords")}
                      />
                      <p className="text-xs text-muted-foreground">{tUi("For search optimization")}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label htmlFor="authorName">{tUi("Author Name")}</Label>
                      <Input
                        id="authorName"
                        value={authorName}
                        onChange={(e) => setAuthorName(e.target.value)}
                        placeholder={tUi("Author name")}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="status">{tUi("Status *")}</Label>
                      <Select value={status} onValueChange={setStatus}>
                        <SelectTrigger id="status">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {STATUS_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {tUi(opt.label)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="language">{tUi("Language")}</Label>
                    <Input
                      id="language"
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      placeholder={tUi("en")}
                    />
                    <p className="text-xs text-muted-foreground">{tUi("ISO 639-1 language code (e.g., en, es, fr)")}</p>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="customData">{tUi("Custom Data")}</Label>
                    <Textarea
                      id="customData"
                      value={customDataText}
                      onChange={(e) => setCustomDataText(e.target.value)}
                      placeholder={tUi("{\"source\":\"portal\",\"audience\":\"agents\"}")}
                      rows={6}
                      className="font-mono text-xs"
                    />
                    <p className="text-xs text-muted-foreground">{tUi("Enter a valid JSON object. Leave empty to save an empty object.")}</p>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        <SheetFooter className="px-6 py-4 border-t flex flex-row justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >{tUi("Cancel")}</Button>
          <Button
            onClick={handleSave}
            disabled={saving || !title.trim() || !slug.trim() || !content.trim() || !category.trim()}
          >
            {saving ? tUi("Saving...") : tUi("Save Changes")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
