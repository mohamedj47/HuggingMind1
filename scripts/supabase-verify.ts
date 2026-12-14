import assert from "node:assert/strict";
import crypto from "node:crypto";
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../types/database.ts";

function getEnv(name: string): string {
  return (process.env[name] || "").trim();
}

async function main() {
  const supabaseUrl = getEnv("SUPABASE_URL") || getEnv("VITE_SUPABASE_URL");
  const publicKey = getEnv("SUPABASE_PUBLISHABLE_KEY") || getEnv("VITE_SUPABASE_PUBLISHABLE_KEY");
  const secretKey = getEnv("SUPABASE_SECRET_KEY");

  if (!supabaseUrl || !publicKey) {
    console.error(
      "Cannot run live verification: VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are not configured in local .env."
    );
    process.exit(1);
  }

  const anonClient = createClient<Database>(supabaseUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Connection & public schema reachability check
  const { error: profilesErr } = await anonClient.from("profiles").select("id").limit(1);
  assert.equal(profilesErr, null, `Public profiles query failed: ${profilesErr?.message}`);
  console.log("PASS [1/8]: Connected to live Supabase project & verified public.profiles reachability.");

  // 2. Anonymous RLS check on private tables
  const { data: anonSettings } = await anonClient.from("user_settings").select("user_id").limit(1);
  assert.equal((anonSettings || []).length, 0, "Anonymous client must not read user_settings");
  const { data: anonBookmarks } = await anonClient.from("bookmarks").select("id").limit(1);
  assert.equal((anonBookmarks || []).length, 0, "Anonymous client must not read bookmarks");
  console.log("PASS [2/8]: Verified anonymous access is blocked on private user tables.");

  if (!secretKey) {
    console.log(
      "PARTIAL PASS: Basic connection verified. Provide SUPABASE_SECRET_KEY in local .env (server-only) to execute full two-user auth, avatar, and RLS isolation tests."
    );
    return;
  }

  const adminClient = createClient<Database>(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = crypto.randomBytes(4).toString("hex");
  const emailA = `hm_verify_a_${runId}@example.com`;
  const emailB = `hm_verify_b_${runId}@example.com`;
  const password = `HmVerify!${crypto.randomBytes(8).toString("hex")}`;
  const usernameA = `verify_a_${runId}`;
  const usernameB = `verify_b_${runId}`;

  let userAId = "";
  let userBId = "";
  let uploadedAvatarPath = "";

  const clientA = createClient<Database>(supabaseUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const clientB = createClient<Database>(supabaseUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // 3. Provision two ephemeral test users & verify handle_new_user() trigger
    const { data: createdA, error: errA } = await adminClient.auth.admin.createUser({
      email: emailA,
      password,
      email_confirm: true,
      user_metadata: { username: usernameA, full_name: "Verify User A" },
    });
    assert.equal(errA, null, `Failed creating userA: ${errA?.message}`);
    userAId = createdA.user.id;

    const { data: createdB, error: errB } = await adminClient.auth.admin.createUser({
      email: emailB,
      password,
      email_confirm: true,
      user_metadata: { username: usernameB, full_name: "Verify User B" },
    });
    assert.equal(errB, null, `Failed creating userB: ${errB?.message}`);
    userBId = createdB.user.id;

    const loginA = await clientA.auth.signInWithPassword({ email: emailA, password });
    assert.equal(loginA.error, null, `userA login failed: ${loginA.error?.message}`);
    const loginB = await clientB.auth.signInWithPassword({ email: emailB, password });
    assert.equal(loginB.error, null, `userB login failed: ${loginB.error?.message}`);

    const refreshed = await clientA.auth.refreshSession({
      refresh_token: loginA.data.session!.refresh_token,
    });
    assert.equal(refreshed.error, null, `Session refresh failed: ${refreshed.error?.message}`);
    console.log("PASS [3/8]: Verified login and session refresh for two separate accounts.");

    // 4. Verify auto-created profiles & user_settings from handle_new_user trigger
    const { data: profA } = await clientA.from("profiles").select("*").eq("id", userAId).single();
    assert.equal(profA?.username, usernameA, "handle_new_user trigger did not create userA profile");
    const { data: settingsA } = await clientA
      .from("user_settings")
      .select("*")
      .eq("user_id", userAId)
      .single();
    assert.equal(settingsA?.user_id, userAId, "handle_new_user trigger did not create user_settings");
    console.log("PASS [4/8]: Verified automatic profile & user_settings creation trigger.");

    // 5. Profile edit + Avatar upload/delete as userA
    const { data: updatedProfA, error: updateErrA } = await clientA
      .from("profiles")
      .update({
        bio: "Automated Phase 3.1 verification bio",
        website: "https://huggingmind.example.com",
      })
      .eq("id", userAId)
      .select("*")
      .single();
    assert.equal(updateErrA, null, `userA profile update failed: ${updateErrA?.message}`);
    assert.equal(updatedProfA?.bio, "Automated Phase 3.1 verification bio");

    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    uploadedAvatarPath = `${userAId}/verify-${runId}.png`;
    const { error: uploadErr } = await clientA.storage
      .from("avatars")
      .upload(uploadedAvatarPath, pngHeader, { contentType: "image/png", upsert: true });
    assert.equal(uploadErr, null, `userA avatar upload failed: ${uploadErr?.message}`);
    console.log("PASS [5/8]: Verified owner profile editing and avatar upload.");

    // 6. Password recovery link generation check
    const { data: recoveryData, error: recoveryErr } = await adminClient.auth.admin.generateLink({
      type: "recovery",
      email: emailA,
    });
    assert.equal(recoveryErr, null, `Recovery link generation failed: ${recoveryErr?.message}`);
    assert.ok(Boolean(recoveryData?.properties?.action_link), "Missing recovery action link");
    console.log("PASS [6/8]: Verified password recovery link generation.");

    // 7. Two-user RLS Isolation Assertions across tables
    const { data: crossProfileUpdate } = await clientB
      .from("profiles")
      .update({ bio: "TAMPERED_BY_B" })
      .eq("id", userAId)
      .select("*");
    assert.equal((crossProfileUpdate || []).length, 0, "RLS VIOLATION: userB updated userA profile!");

    const { data: crossSettingsRead } = await clientB
      .from("user_settings")
      .select("*")
      .eq("user_id", userAId);
    assert.equal((crossSettingsRead || []).length, 0, "RLS VIOLATION: userB read userA settings!");

    const { data: privRepo, error: privRepoErr } = await clientA
      .from("repositories")
      .insert({
        owner_id: userAId,
        name: "Private Repo",
        slug: `priv-repo-${runId}`,
        repo_type: "model",
        visibility: "private",
      })
      .select("id")
      .single();
    assert.equal(privRepoErr, null, `Failed creating private repo: ${privRepoErr?.message}`);

    const { data: crossRepoRead } = await clientB
      .from("repositories")
      .select("id")
      .eq("id", privRepo!.id);
    assert.equal((crossRepoRead || []).length, 0, "RLS VIOLATION: userB read userA private repository!");

    const { data: privCollection, error: privColErr } = await clientA
      .from("collections")
      .insert({
        owner_id: userAId,
        title: "Private Collection",
        slug: `priv-col-${runId}`,
        visibility: "private",
      })
      .select("id")
      .single();
    assert.equal(privColErr, null, `Failed creating private collection: ${privColErr?.message}`);

    const { error: crossLikeInsertErr } = await clientB.from("likes").insert({
      user_id: userBId,
      target_type: "collection",
      target_id: privCollection!.id,
    });
    assert.ok(
      crossLikeInsertErr !== null,
      "RLS VIOLATION: userB inserted a like on userA's private collection!"
    );
    console.log("PASS [7/8]: Verified two-user table RLS isolation (profiles, settings, private repos, private collections/likes).");

    // 8. Storage RLS Isolation Assertions
    const { error: crossUploadErr } = await clientB.storage
      .from("avatars")
      .upload(`${userAId}/hacked-${runId}.png`, pngHeader, { contentType: "image/png" });
    assert.ok(crossUploadErr !== null, "STORAGE RLS VIOLATION: userB uploaded into userA avatar folder!");

    const { error: crossDeleteErr, data: crossDeleteData } = await clientB.storage
      .from("avatars")
      .remove([uploadedAvatarPath]);
    assert.ok(
      crossDeleteErr !== null || (crossDeleteData || []).length === 0,
      "STORAGE RLS VIOLATION: userB deleted userA avatar!"
    );
    console.log("PASS [8/8]: Verified Storage RLS isolation on avatars bucket.");
  } finally {
    if (uploadedAvatarPath) {
      await adminClient.storage.from("avatars").remove([uploadedAvatarPath]).catch(() => {});
    }
    if (userAId) {
      await adminClient.auth.admin.deleteUser(userAId).catch(() => {});
    }
    if (userBId) {
      await adminClient.auth.admin.deleteUser(userBId).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
