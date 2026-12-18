export default {
  name: 'contactForm',
  type: 'document',
  title: 'Contact Form',
  fields: [
    {
      name: 'name',
      type: 'string',
      title: 'Name',
    },
    {
      name: 'email',
      type: 'string',
      title: 'Email',
    },
    {
      name: 'phoneNumber',
      type: 'string',
      title: 'Phone Number',
    },
    {
      name: 'inquiryType',
      type: 'string',
      title: 'Inquiry Type',
    },
    {name: 'message', type: 'text', title: 'Message'},
    {
      name: 'sentAt',
      type: 'datetime',
      title: 'Sent At',
    },
  ],
}
