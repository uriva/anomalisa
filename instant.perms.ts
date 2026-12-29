const rules = {
  $default: {
    allow: {
      $default: "false",
    },
  },
  attrs: {
    allow: {
      $default: "false",
      create: "false",
    },
  },
  $files: {
    allow: {
      view: "false",
      create: "false",
      update: "false",
      delete: "false",
    },
  },
  $users: {
    allow: {
      view: "auth.id != null && auth.id == data.id",
      create: "data.email != null",
      update: "false",
      delete: "false",
    },
  },
  projects: {
    allow: {
      view: "isOwner",
      create: "isOwner",
      update: "isOwner",
      delete: "isOwner",
    },
    bind: {
      isOwner: "auth.email != null && auth.email in data.ref('owner.email')",
    },
  },
};

export default rules;
